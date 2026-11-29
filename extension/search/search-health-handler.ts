import { invalidatingWrite } from "../core/settings-snapshot.js";
import { defineStorageMessageFamily } from "../core/storage-message-family.js";
import { SEARCH_HEALTH_KEY, recordSearchAttempt } from "./search-health.js";
import type { SearchHealthMessage, SearchHealthResponse } from "../shared/messaging-protocol.js";

interface ValidatedSearchHealthRecord {
  presetId: string;
  ok: boolean;
  latencyMs: number;
}

function parseSearchHealthRecordMessage(message: unknown): ValidatedSearchHealthRecord | null {
  if (!message || typeof message !== "object") {
    return null;
  }
  const raw = message as { presetId?: unknown; ok?: unknown; latencyMs?: unknown };
  if (typeof raw.presetId !== "string" || typeof raw.ok !== "boolean") {
    return null;
  }
  const presetId = raw.presetId.trim();
  if (!presetId) {
    return null;
  }
  const parsedLatency = Number(raw.latencyMs);
  const latencyMs = Number.isFinite(parsedLatency) && parsedLatency >= 0 ? parsedLatency : 0;
  return { presetId, ok: raw.ok, latencyMs };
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
