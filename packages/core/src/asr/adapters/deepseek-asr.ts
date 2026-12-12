import type { HttpStreamResponse } from "../../ports/http-stream.js";
import { DEEPSEEK_ASR_BASE_URL } from "../../settings/presets.js";
import { getErrorMessage } from "../../shared/error-helpers.js";
import { logWarn } from "../../shared/logging.js";
import type { AsrProvider } from "../asr-provider-normalize.js";
import { classifyAsrFailure, type AsrFailureKind } from "../failure-kind.js";
import { blobToUint8Array, encodeMultipartFormData } from "../multipart.js";
import type { TranscriptionResult } from "../protocol.js";
import type { TranscribeArgs } from "./openai-transcriptions.js";

type AsrTranscriptionError = Error & { status?: number; detail?: string; kind?: AsrFailureKind };

function makeTranscriptionError(
  message: string,
  { status, detail, kind }: { status?: number; detail: string; kind: AsrFailureKind }
): AsrTranscriptionError {
  return Object.assign(new Error(message), {
    ...(status !== undefined ? { status } : {}),
    detail,
    kind
  });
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
    provider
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
  http,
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

  const multipart = encodeMultipartFormData([
    {
      name: "file",
      filename: "chunk.wav",
      contentType: wavBlob.type || "audio/wav",
      bytes: await blobToUint8Array(wavBlob)
    }
  ]);

  let response: HttpStreamResponse;
  try {
    response = await http.request({
      url: buildDeepSeekAsrUrl(baseUrl),
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": multipart.contentType
      },
      body: multipart.body,
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (signal?.aborted) {
      const abortError = new Error("已停止生成");
      abortError.name = "AbortError";
      throw abortError;
    }
    if (typeof error === "object" && error !== null) {
      Object.assign(error, {
        kind: classifyPlatformFailure(provider, undefined, getErrorMessage(error))
      });
    }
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

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    throw makeTranscriptionError("响应体不是合法 JSON", {
      status: -1,
      detail: "响应体不是合法 JSON",
      kind: "asr-unknown"
    });
  }

  const rawText = typeof data === "object" && data !== null && "text" in data ? data.text : undefined;
  onProgress?.();
  return {
    text: String(rawText || "").trim()
  };
}
