import { invalidatingWrite } from "../core/settings-snapshot.js";
import { defineStorageMessageFamily } from "@biliscript/core/settings/storage-message-family";
import { SEARCH_HEALTH_KEY, recordSearchAttempt } from "./search-health.js";
import type { SearchHealthMessage, SearchHealthResponse } from "../shared/messaging-protocol.js";

interface ValidatedSearchHealthRecord {
  presetId: string;
  ok: boolean;
  latencyMs: number;
}

function parseSearchHealthRecordMessage(message: unknown): ValidatedSearchHealthRecord | null {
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
  return { presetId, ok: message.ok, latencyMs };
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
          await recordSearchAttemptWithInvalidate({
            presetId: parsed.presetId,
            ok: parsed.ok,
            latencyMs: parsed.latencyMs
          });
        }
        return { ok: true };
      }
    }
  });
}
