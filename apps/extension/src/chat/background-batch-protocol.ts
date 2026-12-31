import type { BackgroundBatchPart, BatchSummaryConfig, BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";
import type { CollectionsQueryInput, CollectionsQueryResult } from "@biliscript/core/bilibili/collections-api";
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

export interface CollectionFailure {
  bvid: string;
  reason: string;
}

export interface CollectionSelection {
  parts: BackgroundBatchPart[];
  failures: CollectionFailure[];
}

export type CollectionExportFormat = "md" | "txt" | "srt" | "vtt" | "notes";

export interface CollectionExportResult {
  files: { name: string; content: string }[];
  failures: CollectionFailure[];
}

export type BatchCommand =
  | { action: "watch" }
  | { action: "directory"; source: BiliDirectorySource }
  | { action: "collections"; input: CollectionsQueryInput }
  | { action: "selection"; bvids: string[] }
  | { action: "export"; keys: string[]; format: CollectionExportFormat }
  | { action: "cancel"; target: number }
  | ({ action: "start"; keys: string[] } & BatchSelection)
  | BatchControl;

export type BatchRequest = BatchCommand & { requestId: number };
export type BatchResult =
  | CollectionSelection
  | { collections: CollectionsQueryResult }
  | { exported: { name: string; length: number }[]; failures: CollectionFailure[] };

export type BatchEvent =
  | { type: "snapshot"; snapshot: BatchSummarySnapshot | null }
  | { type: "file"; requestId: number; index: number; content: string }
  | { type: "reply"; requestId: number; result?: BatchResult; error?: string };

function hasKeys(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(key => typeof key === "string");
}

export function isBatchRequest(value: unknown): value is BatchRequest {
  if (!isRecord(value) || !Number.isSafeInteger(value.requestId)) return false;
  switch (value.action) {
    case "watch": return true;
    case "cancel": return Number.isSafeInteger(value.target);
    case "collections": return isRecord(value.input);
    case "selection": return hasKeys(value.bvids);
    case "export":
      return hasKeys(value.keys) && (value.format === "md" || value.format === "txt" ||
        value.format === "srt" || value.format === "vtt" || value.format === "notes");
    case "directory": {
      const source = value.source;
      if (!isRecord(source)) return false;
      if (source.kind === "cheese") return typeof source.epId === "string" && /^[1-9]\d*$/.test(source.epId);
      if (source.kind === "video") return typeof source.bvid === "string";
      if (source.kind === "season") return typeof source.bvid === "string" ||
        (typeof source.mid === "string" && typeof source.seasonId === "string");
      return source.kind === "series" && typeof source.mid === "string" && typeof source.seriesId === "string";
    }
    case "start":
      return typeof value.providerId === "string" && typeof value.model === "string" && hasKeys(value.keys) &&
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
  if (!Number.isSafeInteger(value.requestId)) return false;
  if (value.type === "file") return Number.isSafeInteger(value.index) && typeof value.content === "string";
  return value.type === "reply" && (value.result === undefined || isRecord(value.result));
}

export const partKey = (part: Pick<BackgroundBatchPart, "bvid" | "cid">) => part.bvid + ":" + part.cid;
