import type { ChatSessionMessage } from "./conversation-types.js";

export interface GeneralIndexChange {
  id: string;
  seq: number;
  segmentPosition: number;
  message?: ChatSessionMessage;
  pageTitle?: string;
  pageOrigin?: string;
}

export interface GeneralIndexStore {
  read(keys: string[]): Promise<Record<string, string>>;
  write(changes: Record<string, string | null>): Promise<void>;
}

export type GeneralMessageQuery =
  | { ids: string[] }
  | { sequences: number[] }
  | { segmentId: string }
  | { around: string; radius: number }
  | { recent: number; before?: number }
  | { dirty: number };

export interface GeneralHistorySource extends Pick<GeneralIndexStore, "read"> {
  messages(query: GeneralMessageQuery): Promise<GeneralIndexChange[]>;
  repair(sequences: number[]): Promise<void>;
}
