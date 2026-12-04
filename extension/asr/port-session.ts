import {
  ASR_MSG_CHUNK_PLAN,
  ASR_MSG_CHUNK_QUEUED,
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_DONE,
  ASR_MSG_ERROR,
  ASR_MSG_PROGRESS,
  ASR_MSG_SLICING_DONE,
  ASR_MSG_STREAM_ACK,
  ASR_MSG_STREAM_READY,
  parseAsrPortMessage,
  projectAsrFailureSummary,
  readAsrFailureSummary
} from "./protocol.js";
import type { AsrChunkResult, AsrFailureFields } from "./protocol.js";
import type { AudioChunkPlan } from "./chunker.js";
import type { AsrFailureKind } from "./failure-kind.js";

export interface AsrChunkQueuedMeta {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
}

export interface AsrChunkRecord {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
  result: AsrChunkResult | null;
}

export interface AsrPortSessionResult extends AsrFailureFields {
  results: AsrChunkRecord[];
  totalChunks: number;
  skippedSegments: number;
  failedChunks: number;
}

export type AsrPortSessionError = Error & {
  code?: string;
  reason?: string;
  kind?: AsrFailureKind;
};

export interface AsrPortSessionSink {
  handleMessage(rawMsg: unknown): void;
  fail(error: Error): void;
  isSettled(): boolean;
}

export interface AsrPortSessionOptions {
  onProgress?: (message: string) => void;
  onChunkPlan?: (plan: AudioChunkPlan) => void;
  onChunkQueued?: (chunk: AsrChunkQueuedMeta) => void;
  onSlicingDone?: (info: { totalChunks: number }) => void;
  onChunkResult?: (record: AsrChunkRecord) => void;
  onStreamReady?: () => void;
  onStreamAck?: (seq: number) => void;
  signal?: AbortSignal | null;
}

export type AsrPortSessionTeardown = () => void;

export const ASR_ABORTED_MESSAGE = "ASR 任务已中止" as const;

export function runAsrPortSession(
  options: AsrPortSessionOptions,
  start: (sink: AsrPortSessionSink) => AsrPortSessionTeardown | void
): Promise<AsrPortSessionResult> {
  const {
    onProgress,
    onChunkPlan,
    onChunkQueued,
    onSlicingDone,
    onChunkResult,
    onStreamReady,
    onStreamAck,
    signal
  } = options;
  if (signal?.aborted) {
    return Promise.reject(new Error(ASR_ABORTED_MESSAGE));
  }

  return new Promise<AsrPortSessionResult>((resolve, reject) => {
    const results: AsrChunkRecord[] = [];
    let settled = false;
    let teardown: AsrPortSessionTeardown | undefined;
    let teardownRan = false;
    let inStart = true;
    const pending: { flush: (() => void) | null } = { flush: null };

    const runTeardown = (): void => {
      if (teardownRan || !teardown) return;
      teardownRan = true;
      try {
        teardown();
      } catch {
      }
    };

    const onAbort = (): void => {
      finish(reject, new Error(ASR_ABORTED_MESSAGE));
    };

    const finish = <V>(callback: (value: V) => void, value: V): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (inStart) {
        pending.flush = () => {
          runTeardown();
          callback(value);
        };
        return;
      }
      runTeardown();
      callback(value);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const sink: AsrPortSessionSink = {
      isSettled: () => settled,
      fail: (error: Error) => {
        finish(reject, error);
      },
      handleMessage: (rawMsg: unknown) => {
        if (settled) return;
        const msg = parseAsrPortMessage(rawMsg);
        if (!msg) return;
        switch (msg.type) {
          case ASR_MSG_STREAM_READY:
            onStreamReady?.();
            break;
          case ASR_MSG_STREAM_ACK:
            onStreamAck?.(msg.seq);
            break;
          case ASR_MSG_PROGRESS:
            try {
              onProgress?.(msg.text);
            } catch {
            }
            break;
          case ASR_MSG_CHUNK_PLAN:
            try {
              onChunkPlan?.({
                firstChunkSeconds: msg.firstChunkSeconds,
                chunkSeconds: msg.chunkSeconds
              });
            } catch {
            }
            break;
          case ASR_MSG_CHUNK_QUEUED:
            try {
              onChunkQueued?.({
                index: msg.index,
                startSec: msg.startSec,
                durationSec: msg.durationSec,
                ...(msg.overlapLeadSec !== undefined ? { overlapLeadSec: msg.overlapLeadSec } : {})
              });
            } catch {
            }
            break;
          case ASR_MSG_SLICING_DONE:
            try {
              onSlicingDone?.({ totalChunks: msg.totalChunks });
            } catch {
            }
            break;
          case ASR_MSG_CHUNK_RESULT: {
            const record: AsrChunkRecord = {
              index: msg.index,
              startSec: msg.startSec,
              durationSec: msg.durationSec,
              ...(msg.overlapLeadSec !== undefined ? { overlapLeadSec: msg.overlapLeadSec } : {}),
              result: msg.result
            };
            results.push(record);
            try {
              onChunkResult?.(record);
            } catch {
            }
            break;
          }
          case ASR_MSG_DONE:
            results.sort((a, b) => a.index - b.index);
            finish(resolve, {
              results,
              totalChunks: msg.totalChunks || results.length,
              skippedSegments: msg.skippedSegments,
              failedChunks: msg.failedChunks,
              ...projectAsrFailureSummary(readAsrFailureSummary(msg))
            });
            break;
          case ASR_MSG_ERROR: {
            const error: AsrPortSessionError = new Error(msg.error);
            if (msg.code) {
              error.code = msg.code;
            }
            if (msg.reason) {
              error.reason = msg.reason;
            }
            if (msg.kind) {
              error.kind = msg.kind;
            }
            finish(reject, error);
            break;
          }
          default: {
            const _exhaustive: never = msg;
            void _exhaustive;
          }
        }
      }
    };

    try {
      const maybeTeardown = start(sink);
      if (typeof maybeTeardown === "function") {
        teardown = maybeTeardown;
      }
    } catch (error) {
      finish(reject, error instanceof Error ? error : new Error(String(error)));
    } finally {
      inStart = false;
    }

    if (pending.flush) {
      const flush = pending.flush;
      pending.flush = null;
      flush();
    }
  });
}
