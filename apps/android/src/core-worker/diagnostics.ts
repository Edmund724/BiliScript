import { readAsrFailureSummary } from "@biliscript/core/asr/protocol";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { isRecord } from "@biliscript/core/shared/record";

declare function __diagnostic(type: string, code: string): void;
declare function __diagnosticProvider(preset: string, base: string, model: string): void;

export function describeProvider(provider: { presetId?: string | undefined; baseUrl?: string | undefined; model?: string | undefined }) {
  if (typeof __diagnosticProvider === "function") {
    __diagnosticProvider(provider.presetId ?? "", provider.baseUrl ?? "", provider.model ?? "");
  }
}

function errorCode(error: unknown): string {
  if (!isRecord(error)) return "unknown";
  const asr = readAsrFailureSummary(error);
  const status = asr?.status ?? error.status;
  if ((typeof status === "number" || typeof status === "string") && /^[1-5][0-9]{2}$/.test(String(status))) {
    return String(status);
  }
  if (error.name === "TimeoutError") return "timeout";
  switch (asr?.kind) {
    case "asr-auth": return "auth";
    case "asr-quota": return "quota";
    case "asr-ratelimit": return "rate-limit";
    case "asr-media": return "media";
    case "asr-network": return "network";
    case "asr-server": return "server";
    case "no-asr-config": return "config";
    default: return "unknown";
  }
}

export function diagnostic(type: "stage" | "retry" | "failure" | "partial" | "ignore", code = "unknown") {
  if (typeof __diagnostic === "function") __diagnostic(type, code);
}

export function taskRetry(error: unknown) {
  diagnostic("retry", errorCode(error));
}

export function taskFailure(error: unknown) {
  diagnostic("failure", errorCode(error));
}

export function diagnosticHttp(http: HttpStreamPort): HttpStreamPort {
  if (typeof __diagnostic !== "function") return http;
  return {
    supportsStreaming: http.supportsStreaming,
    async request(request) {
      try {
        const response = await http.request(request);
        if (!response.ok) diagnostic("failure", String(response.status));
        return response;
      } catch (error) {
        if (!request.signal?.aborted) diagnostic("failure", "network");
        throw error;
      }
    }
  };
}
