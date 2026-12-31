import type { TranscriptionResult } from "@biliscript/core/asr/protocol";
import type { SiteId } from "@biliscript/core/shared/site";

export const ASR_RECOVERY_KEY = "asr-recovery-v1";
export const RECOVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface AsrRecoverySource {
  origin?: "agent-bridge" | "agent-bridge-remote";
  site: SiteId;
  bvid: string;
  cid: string;
  title: string;
  pageIndex: number;
  durationSec: number;
  audioTrackId: string;
}

export interface AsrRecoveryTask extends Pick<AsrRecoverySource, "site" | "bvid" | "cid" | "title" | "pageIndex"> {
  id: string;
  completedChunks: number;
  updatedAt: number;
  busy: boolean;
}

interface ChunkRequest {
  id: string;
  configHash: string;
  index: number;
  chunkHash: string;
}

export type AsrRecoveryRequest =
  | { action: "list"; pagesOnly?: boolean }
  | { action: "begin"; source: AsrRecoverySource; resumeId?: string; retry: boolean }
  | { action: "discard"; id: string }
  | { action: "heartbeat"; id: string }
  | { action: "finish"; id: string; completed: boolean }
  | ({ action: "lookup" } & ChunkRequest)
  | ({ action: "save"; result: TranscriptionResult } & ChunkRequest);

export interface AsrRecoveryReply {
  tasks?: AsrRecoveryTask[];
  id?: string;
  result?: TranscriptionResult | null;
}
