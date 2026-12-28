import { invalidatingWrite } from "../core/settings-snapshot.js";
import { defineStorageMessageFamily } from "@biliscript/core/settings/storage-message-family";
import { isFailureKind } from "@biliscript/core/shared/fallback-policy";
import { SEARCH_HEALTH_KEY, recordSearchAttempt, type RecordSearchAttemptInput } from "./search-health.js";
import type { SearchHealthMessage, SearchHealthResponse } from "../shared/messaging-protocol.js";

function parseSearchHealthRecordMessage(message: unknown): RecordSearchAttemptInput | null {
  if (!message || typeof message !== "object" || !("presetId" in message) || !("ok" in message)) {
    return null;
  }
  if (typeof message.presetId !== "string" || typeof message.ok !== "boolean") {
    return null;
  }
  const presetId = message.presetId.trim();
  if (!presetId) {
    return null;
  }
  const rawLatency = "latencyMs" in message ? message.latencyMs : undefined;
  const parsedLatency = Number(rawLatency);
  const latencyMs = Number.isFinite(parsedLatency) && parsedLatency >= 0 ? parsedLatency : 0;
  const failure = "failure" in message ? message.failure : undefined;
  const retryAfterMs = "retryAfterMs" in message ? message.retryAfterMs : undefined;
  return {
    presetId, ok: message.ok, latencyMs,
    ...(isFailureKind(failure) ? { failure } : {}),
    ...(typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? { retryAfterMs } : {})
  };
}

export function createSearchHealthHandler(): (
  message: SearchHealthMessage,
  sender: unknown,
  sendResponse: (response: SearchHealthResponse) => void
) => void {
  const recordSearchAttemptWithInvalidate = invalidatingWrite(recordSearchAttempt, [SEARCH_HEALTH_KEY]);

  return defineStorageMessageFamily<SearchHealthMessage, SearchHealthResponse>({
    type: "search-health",
    unknownOpText: "不支持的搜索健康度操作：",
    ops: {
      record: async (message) => {
        const parsed = parseSearchHealthRecordMessage(message);
        if (parsed) {
          await recordSearchAttemptWithInvalidate(parsed);
        }
        return { ok: true };
      }
    }
  });
}
