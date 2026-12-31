import type { BackgroundBatchPart, BatchSummaryConfig, BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";
import type { BiliDirectorySource } from "@biliscript/core/bilibili/part-directory";
import { isRecord } from "@biliscript/core/shared/record";

export const BACKGROUND_BATCH_PORT = "background-batch";
export const BACKGROUND_BATCH_KEY = "background-batch-v1";

export type BatchControl =
  | { action: "pause" | "stop" | "dismiss"; id: string }
  | { action: "resume"; id: string; confirmation?: string }
  | { action: "retry"; id: string; indices: number[] };

export interface BatchSelection {
  config: BatchSummaryConfig;
  providerId: string;
  model: string;
}

export type BatchCommand =
  | { action: "watch" }
  | { action: "directory"; source: BiliDirectorySource }
  | { action: "cancel-directory" }
  | ({ action: "start"; keys: string[] } & BatchSelection)
  | BatchControl;

export type BatchRequest = BatchCommand & { requestId: number };
export type BatchEvent =
  | { type: "snapshot"; snapshot: BatchSummarySnapshot | null }
  | { type: "reply"; requestId: number; parts?: BackgroundBatchPart[]; error?: string };

export function isBatchRequest(value: unknown): value is BatchRequest {
  if (!isRecord(value) || !Number.isSafeInteger(value.requestId)) return false;
  switch (value.action) {
    case "watch": case "cancel-directory": return true;
    case "directory": {
      const source = value.source;
      if (!isRecord(source)) return false;
      if (source.kind === "video") return typeof source.bvid === "string";
      if (source.kind === "season") return typeof source.bvid === "string" ||
        (typeof source.mid === "string" && typeof source.seasonId === "string");
      return source.kind === "series" && typeof source.mid === "string" && typeof source.seriesId === "string";
    }
    case "start":
      return typeof value.providerId === "string" && typeof value.model === "string" &&
        Array.isArray(value.keys) && value.keys.every(key => typeof key === "string") &&
        isRecord(value.config) && typeof value.config.prompt === "string" && typeof value.config.skipNoSubtitle === "boolean";
    case "retry": return typeof value.id === "string" && Array.isArray(value.indices);
    case "resume": case "pause": case "stop": case "dismiss": return typeof value.id === "string";
    default: return false;
  }
}

export function isBatchEvent(value: unknown): value is BatchEvent {
  if (!isRecord(value)) return false;
  if (value.type === "snapshot") return value.snapshot === null ||
    (isRecord(value.snapshot) && isRecord(value.snapshot.background) && Array.isArray(value.snapshot.items));
  return value.type === "reply" && Number.isSafeInteger(value.requestId);
}

export const partKey = (part: Pick<BackgroundBatchPart, "bvid" | "cid">) => part.bvid + ":" + part.cid;
