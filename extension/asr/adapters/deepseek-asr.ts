import type { AsrProvider } from "../asr-provider-store.js";
import { classifyAsrFailure } from "../failure-kind.js";
import type { AsrFailureKind, AsrFailureProviderLike } from "../failure-kind.js";
import type { TranscriptionResult } from "../protocol.js";
import type { TranscribeArgs } from "./openai-transcriptions.js";
import { DEEPSEEK_ASR_BASE_URL } from "../../core/presets.js";
import { logWarn } from "../../shared/logging.js";
import { getErrorMessage } from "../../shared/error-helpers.js";

type AsrTranscriptionError = Error & { status?: number; detail?: string; kind?: AsrFailureKind };

function makeTranscriptionError(
  message: string,
  { status, detail, kind }: { status?: number; detail: string; kind: AsrFailureKind }
): AsrTranscriptionError {
  const error = new Error(message) as AsrTranscriptionError;
  if (status !== undefined) {
    error.status = status;
  }
  error.detail = detail;
  error.kind = kind;
  return error;
}

function classifyPlatformFailure(
  provider: AsrProvider,
  status: number | null | undefined,
  body: string
): AsrFailureKind {
  return classifyAsrFailure({
    source: "platform",
    ...(status !== undefined ? { status } : {}),
    body,
    provider: provider as AsrFailureProviderLike
  });
}

export function buildDeepSeekAsrUrl(baseUrl: string): string {
  const normalized = String(baseUrl || DEEPSEEK_ASR_BASE_URL).trim().replace(/\/+$/, "");
  if (!normalized) {
    return `${DEEPSEEK_ASR_BASE_URL}/tools/asr`;
  }
  if (/\/tools\/asr$/i.test(normalized)) {
    return normalized;
  }
  if (/\/v1$/i.test(normalized)) {
    return `${normalized}/tools/asr`;
  }
  return `${normalized}/v1/tools/asr`;
}

export async function transcribe({
  wavBlob,
  provider,
  signal,
  onProgress
}: TranscribeArgs): Promise<TranscriptionResult> {
  const baseUrl = String(provider?.baseUrl || DEEPSEEK_ASR_BASE_URL).trim().replace(/\/+$/, "");
  const apiKey = String(provider?.apiKey || "").trim();
  if (!apiKey) {
    const detail = "官方 DeepSeek AI Key 未配置";
    throw makeTranscriptionError(detail, {
      detail,
      kind: "no-asr-config"
    });
  }

  const form = new FormData();
  form.append("file", wavBlob, "chunk.wav");

  let response: Response;
  try {
    response = await fetch(buildDeepSeekAsrUrl(baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`
      },
      body: form,
      ...(signal !== undefined ? { signal } : {})
    });
  } catch (error) {
    if (signal?.aborted) {
      const abortError = new Error("已停止生成");
      abortError.name = "AbortError";
      throw abortError;
    }
    (error as AsrTranscriptionError).kind = classifyPlatformFailure(
      provider,
      undefined,
      getErrorMessage(error)
    );
    throw error;
  }

  if (!response.ok) {
    let raw = "";
    try {
      raw = await response.text();
    } catch {
    }
    const detail = raw.slice(0, 200);
    logWarn("[BILISCRIPT] deepseek asr rejected transcription request", {
      status: response.status,
      body: raw
    });
    throw makeTranscriptionError(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`, {
      status: response.status,
      detail,
      kind: classifyPlatformFailure(provider, response.status, raw)
    });
  }

  let data: { text?: unknown } | null = null;
  try {
    data = (await response.json()) as { text?: unknown };
  } catch {
    throw makeTranscriptionError("响应体不是合法 JSON", {
      status: -1,
      detail: "响应体不是合法 JSON",
      kind: "asr-unknown"
    });
  }

  onProgress?.();
  return {
    text: String(data?.text || "").trim()
  };
}
