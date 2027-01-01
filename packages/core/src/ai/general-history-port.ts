import type { ChatSessionMessage } from "./conversation-types.js";

export interface GeneralIndexChange {
  id: string;
  seq: number;
  segmentPosition: number;
  message?: ChatSessionMessage;
  pageTitle?: string;
  pageOrigin?: string;
}

export interface GeneralScoreRequest {
  average: number;
  threshold: number;
  terms: { key: string; shard: number; factor: number }[];
  plans: number[][];
  tieBlocks: number[];
}

export interface GeneralIndexReader {
  read(keys: string[]): Promise<Record<string, string>>;
  scoreBlocks?(request: GeneralScoreRequest): number[] | undefined;
}

export interface GeneralIndexStore extends GeneralIndexReader {
  write(changes: Record<string, string | null>): Promise<void>;
}

export type GeneralMessageQuery =
  | { ids: string[] }
  | { sequences: number[] }
  | { segmentId: string }
  | { around: string; radius: number }
  | { recent: number; before?: number }
  | { dirty: number };

export interface GeneralHistorySource extends GeneralIndexReader {
  messages(query: GeneralMessageQuery): Promise<GeneralIndexChange[]>;
  repair(sequences: number[]): Promise<void>;
}
