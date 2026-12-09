import type { OfflineModelSourceId } from "./offline-model-registry.js";

const DEFAULT_OFFLINE_MODEL_ID = "sensevoice-small-int8" as const;

function isSourceId(value: unknown): value is OfflineModelSourceId {
  return value === "modelscope" || value === "huggingface";
}

export const OFFLINE_ASR_MODEL_PORT_NAME = "offline-asr-model-progress" as const;
export const OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE = "offscreen-offline-asr-model" as const;

export type OfflineModelPhase =
  | "not-installed"
  | "downloading"
  | "verifying"
  | "ready"
  | "error";

export type OfflineModelOp = "status" | "download" | "cancel" | "delete";

export interface OfflineModelStatusSnapshot {
  readonly modelId: string;
  readonly phase: OfflineModelPhase;
  readonly sourceId: OfflineModelSourceId;
  readonly installedBytes: number;
  readonly totalBytes: number;
  readonly downloadedBytes: number;
  readonly currentFile: string;
  readonly progress: number;
  readonly speedBytesPerSec: number;
  readonly error?: string;
  readonly fallbackUsed?: boolean;
  readonly installedAt?: number;
}

export interface OfflineAsrModelMessage {
  readonly type: "offline-asr-model";
  readonly op: OfflineModelOp;
  readonly modelId?: string;
  readonly sourceId?: OfflineModelSourceId;
  readonly allowFallback?: boolean;
}

export type OfflineAsrModelResponse =
  | { readonly ok: true; readonly status: OfflineModelStatusSnapshot }
  | { readonly ok: false; readonly error?: string };

export interface OffscreenOfflineAsrModelMessage {
  readonly type: typeof OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE;
  readonly op: OfflineModelOp;
  readonly modelId?: string;
  readonly sourceId?: OfflineModelSourceId;
  readonly allowFallback?: boolean;
}

export interface OfflineAsrModelPortEvent {
  readonly type: "status";
  readonly status: OfflineModelStatusSnapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isOfflineModelPhase(value: unknown): value is OfflineModelPhase {
  return (
    value === "not-installed" ||
    value === "downloading" ||
    value === "verifying" ||
    value === "ready" ||
    value === "error"
  );
}

export function isOfflineModelOp(value: unknown): value is OfflineModelOp {
  return value === "status" || value === "download" || value === "cancel" || value === "delete";
}

export function isOfflineModelStatusSnapshot(value: unknown): value is OfflineModelStatusSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.modelId !== "string" || !value.modelId) return false;
  if (!isOfflineModelPhase(value.phase)) return false;
  if (!isSourceId(value.sourceId)) return false;
  if (typeof value.installedBytes !== "number" || !Number.isFinite(value.installedBytes)) return false;
  if (typeof value.totalBytes !== "number" || !Number.isFinite(value.totalBytes)) return false;
  if (typeof value.downloadedBytes !== "number" || !Number.isFinite(value.downloadedBytes)) return false;
  if (typeof value.currentFile !== "string") return false;
  if (typeof value.progress !== "number" || !Number.isFinite(value.progress)) return false;
  if (typeof value.speedBytesPerSec !== "number" || !Number.isFinite(value.speedBytesPerSec)) return false;
  if (value.error !== undefined && typeof value.error !== "string") return false;
  if (value.fallbackUsed !== undefined && typeof value.fallbackUsed !== "boolean") return false;
  if (value.installedAt !== undefined && typeof value.installedAt !== "number") return false;
  return true;
}

export function isOffscreenOfflineAsrModelMessage(
  value: unknown
): value is OffscreenOfflineAsrModelMessage {
  if (!isRecord(value)) return false;
  if (value.type !== OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE) return false;
  if (!isOfflineModelOp(value.op)) return false;
  if (value.modelId !== undefined && typeof value.modelId !== "string") return false;
  if (value.sourceId !== undefined && !isSourceId(value.sourceId)) return false;
  if (value.allowFallback !== undefined && typeof value.allowFallback !== "boolean") return false;
  return true;
}

export function isOfflineAsrModelPortEvent(value: unknown): value is OfflineAsrModelPortEvent {
  return isRecord(value) && value.type === "status" && isOfflineModelStatusSnapshot(value.status);
}

export function isOfflineAsrModelResponse(value: unknown): value is OfflineAsrModelResponse {
  if (!isRecord(value) || typeof value.ok !== "boolean") return false;
  if (value.ok) {
    return isOfflineModelStatusSnapshot(value.status);
  }
  return value.error === undefined || typeof value.error === "string";
}

export function resolveOfflineModelId(modelId?: string): string {
  const trimmed = typeof modelId === "string" ? modelId.trim() : "";
  return trimmed || DEFAULT_OFFLINE_MODEL_ID;
}
