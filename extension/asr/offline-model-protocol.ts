import type { OfflineModelSourceId } from "./offline-model-registry.js";

const DEFAULT_OFFLINE_MODEL_ID = "sensevoice-small-int8" as const;

export const OFFLINE_ASR_MODEL_PORT_NAME = "offline-asr-model-progress" as const;
export const OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE = "offscreen-offline-asr-model" as const;
export const OFFLINE_ASR_FORCE_WASM_STORAGE_KEY = "offlineAsrForceWasm" as const;

export type OfflineAsrBackend = "webgpu" | "wasm";

export type OfflineModelPhase =
  | "not-installed"
  | "downloading"
  | "verifying"
  | "ready"
  | "error";

export type OfflineModelOp = "status" | "download" | "cancel" | "delete" | "set-force-wasm";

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
  readonly activeBackend?: OfflineAsrBackend | null;
  readonly forceWasm?: boolean;
}

export interface OfflineAsrModelMessage {
  readonly type: "offline-asr-model";
  readonly op: OfflineModelOp;
  readonly modelId?: string;
  readonly sourceId?: OfflineModelSourceId;
  readonly allowFallback?: boolean;
  readonly forceWasm?: boolean;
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
  readonly forceWasm?: boolean;
}

export interface OfflineAsrModelPortEvent {
  readonly type: "status";
  readonly status: OfflineModelStatusSnapshot;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isSourceId(v: unknown): v is OfflineModelSourceId {
  return v === "modelscope" || v === "huggingface";
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function isOfflineModelPhase(v: unknown): v is OfflineModelPhase {
  return v === "not-installed" || v === "downloading" || v === "verifying" || v === "ready" || v === "error";
}

export function isOfflineAsrBackend(v: unknown): v is OfflineAsrBackend {
  return v === "webgpu" || v === "wasm";
}

export function isOfflineModelOp(v: unknown): v is OfflineModelOp {
  return v === "status" || v === "download" || v === "cancel" || v === "delete" || v === "set-force-wasm";
}

export function isOfflineModelStatusSnapshot(v: unknown): v is OfflineModelStatusSnapshot {
  return (
    isRecord(v) &&
    typeof v.modelId === "string" &&
    v.modelId.length > 0 &&
    isOfflineModelPhase(v.phase) &&
    isSourceId(v.sourceId) &&
    isFiniteNum(v.installedBytes) &&
    isFiniteNum(v.totalBytes) &&
    isFiniteNum(v.downloadedBytes) &&
    typeof v.currentFile === "string" &&
    isFiniteNum(v.progress) &&
    isFiniteNum(v.speedBytesPerSec) &&
    (v.error === undefined || typeof v.error === "string") &&
    (v.fallbackUsed === undefined || typeof v.fallbackUsed === "boolean") &&
    (v.installedAt === undefined || typeof v.installedAt === "number") &&
    (v.activeBackend === undefined || v.activeBackend === null || isOfflineAsrBackend(v.activeBackend)) &&
    (v.forceWasm === undefined || typeof v.forceWasm === "boolean")
  );
}

export function isOffscreenOfflineAsrModelMessage(v: unknown): v is OffscreenOfflineAsrModelMessage {
  return (
    isRecord(v) &&
    v.type === OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE &&
    isOfflineModelOp(v.op) &&
    (v.modelId === undefined || typeof v.modelId === "string") &&
    (v.sourceId === undefined || isSourceId(v.sourceId)) &&
    (v.allowFallback === undefined || typeof v.allowFallback === "boolean") &&
    (v.forceWasm === undefined || typeof v.forceWasm === "boolean")
  );
}

export function isOfflineAsrModelPortEvent(v: unknown): v is OfflineAsrModelPortEvent {
  return isRecord(v) && v.type === "status" && isOfflineModelStatusSnapshot(v.status);
}

export function isOfflineAsrModelResponse(v: unknown): v is OfflineAsrModelResponse {
  if (!isRecord(v) || typeof v.ok !== "boolean") return false;
  return v.ok ? isOfflineModelStatusSnapshot(v.status) : v.error === undefined || typeof v.error === "string";
}

export function resolveOfflineModelId(modelId?: string): string {
  return (typeof modelId === "string" ? modelId.trim() : "") || DEFAULT_OFFLINE_MODEL_ID;
}
