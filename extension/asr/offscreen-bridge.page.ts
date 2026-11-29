import { consumeRuntimeLastError, sendRuntimeMessage, sendOffloadMessage } from "../shared/messaging.js";
import { bytesToBase64 } from "../shared/bytes.js";
import { getErrorMessage, withTimeout } from "../shared/error-helpers.js";
import {
  ASR_DECODE_PORT_NAME,
  ASR_DECODE_ACTION,
  ASR_STREAM_INIT_ACTION,
  ASR_STREAM_CHUNK_ACTION,
  ASR_STREAM_END_ACTION,
  ASR_STREAM_ERROR_ACTION,
  ASR_MSG_PROGRESS,
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_DONE,
  ASR_MSG_ERROR,
  ASR_MSG_STREAM_READY,
  ASR_MSG_STREAM_ACK,
  ASR_TASK_PREPARE,
  ASR_TASK_CLEANUP,
  ASR_PROBE_ACTION,
  ASR_MSG_PROBE_RESULT,
  ASR_PROBE_TIMEOUT_MS,
  isAsrFailureKind,
  parseAsrChunkResult,
  readAsrFailureSummary,
  projectAsrFailureSummary
} from "./protocol.js";
import type { AsrFailureKind } from "./failure-kind.js";
import type { OffloadTaskResponse } from "../shared/messaging-protocol.js";
import type {
  AsrChunkResult,
  AsrTriggerMode,
  AsrPortMessage,
  AsrProbeResultMessage,
  AsrFailureFields
} from "./protocol.js";

export type { AsrChunkResult } from "./protocol.js";

export type AsrProbeResult = { ok: true } | { ok: false; error: string };

export type PushedAudioSegment =
  | { kind: "init"; bytes: Uint8Array }
  | { kind: "chunk"; bytes: Uint8Array };

export type AudioStreamSource = (ctx: {
  signal: AbortSignal;
}) => AsyncIterable<PushedAudioSegment>;

export interface AsrChunkRecord {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
  result: AsrChunkResult | null;
}

interface OffscreenChunkHostBaseArgs {
  trigger?: AsrTriggerMode;
  onProgress?: (message: string) => void;
  onChunkResult?: (record: AsrChunkRecord) => void;
  signal?: AbortSignal | null;
}

export type OffscreenChunkHostUrlArgs = OffscreenChunkHostBaseArgs & {
  sourceMode: "url";
  audioUrl: string;
  backupUrls?: string[];
  streamSource?: never;
};

export type OffscreenChunkHostStreamArgs = OffscreenChunkHostBaseArgs & {
  sourceMode: "stream";
  streamSource: AudioStreamSource;
  audioUrl?: never;
  backupUrls?: never;
};

export type OffscreenChunkHostArgs =
  | OffscreenChunkHostUrlArgs
  | OffscreenChunkHostStreamArgs;

export interface OffscreenChunkHostResult extends AsrFailureFields {
  results: AsrChunkRecord[];
  totalChunks: number;
  skippedSegments: number;
  failedChunks: number;
}

export type OffscreenChunkHost = (args: OffscreenChunkHostArgs) => Promise<OffscreenChunkHostResult>;

export interface OffscreenChunkHostDeps {
  prepare?: () => Promise<OffloadTaskResponse>;
  prepareStream?: () => Promise<OffloadTaskResponse>;
  cleanup?: (ruleId: number) => Promise<OffloadTaskResponse>;
}

const MAX_STREAM_INFLIGHT_CHUNKS = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAsrPortMessage(raw: unknown): AsrPortMessage | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  switch (raw.type) {
    case ASR_MSG_STREAM_READY:
      return { type: ASR_MSG_STREAM_READY };
    case ASR_MSG_STREAM_ACK:
      return { type: ASR_MSG_STREAM_ACK, seq: Number(raw.seq) || 0 };
    case ASR_MSG_PROGRESS:
      return { type: ASR_MSG_PROGRESS, text: String(raw.text || "") };
    case ASR_MSG_CHUNK_RESULT: {
      const hasOverlap =
        raw.overlapLeadSec !== undefined && Number.isFinite(Number(raw.overlapLeadSec));
      return {
        type: ASR_MSG_CHUNK_RESULT,
        index: Number(raw.index) || 0,
        startSec: Number(raw.startSec) || 0,
        durationSec: Number(raw.durationSec) || 0,
        ...(hasOverlap ? { overlapLeadSec: Math.max(0, Number(raw.overlapLeadSec)) } : {}),
        result: parseAsrChunkResult(raw.result)
      };
    }
    case ASR_MSG_DONE:
      return {
        type: ASR_MSG_DONE,
        totalChunks: Number(raw.totalChunks) || 0,
        skippedSegments: Number(raw.skippedSegments) || 0,
        failedChunks: Number(raw.failedChunks) || 0,
        ...projectAsrFailureSummary(readAsrFailureSummary(raw))
      };
    case ASR_MSG_ERROR:
      return {
        type: ASR_MSG_ERROR,
        error: typeof raw.error === "string" && raw.error ? raw.error : "音频转写失败",
        ...(typeof raw.code === "string" && raw.code ? { code: raw.code } : {}),
        ...(typeof raw.reason === "string" && raw.reason ? { reason: raw.reason } : {}),
        ...(isAsrFailureKind(raw.kind) ? { kind: raw.kind } : {})
      };
    default:
      return null;
  }
}

function parseAsrProbeResultMessage(raw: unknown): AsrProbeResultMessage | null {
  if (!isRecord(raw) || raw.type !== ASR_MSG_PROBE_RESULT || typeof raw.ok !== "boolean") {
    return null;
  }
  if (raw.ok) {
    return { type: ASR_MSG_PROBE_RESULT, ok: true };
  }
  const status = Number(raw.status);
  return {
    type: ASR_MSG_PROBE_RESULT,
    ok: false,
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(isAsrFailureKind(raw.kind) ? { kind: raw.kind } : {}),
    ...(raw.status !== undefined && Number.isFinite(status) ? { status } : {})
  };
}

export function createOffscreenChunkHost(deps: OffscreenChunkHostDeps = {}): OffscreenChunkHost {
  const prepare = deps.prepare || (() => sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_PREPARE }));
  const prepareStream =
    deps.prepareStream ||
    (async (): Promise<OffloadTaskResponse> => {
      const resp = await sendRuntimeMessage({ type: "ensure-offscreen-chat" });
      if (resp?.ok === false) {
        return { ok: false, error: resp.error || "音频解码服务启动失败" };
      }
      return { ok: true, ruleId: 0 };
    });
  const cleanupTask = deps.cleanup || ((ruleId) => sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_CLEANUP, ruleId }));
  return async function offscreenChunkHost(
    args: OffscreenChunkHostArgs
  ): Promise<OffscreenChunkHostResult> {
    const { trigger, onProgress, onChunkResult, signal } = args;
    if (signal?.aborted) {
      throw new Error("ASR 任务已中止");
    }
    const prepared = args.sourceMode === "stream" ? await prepareStream() : await prepare();
    if (!prepared?.ok) {
      throw new Error(prepared?.error || "音频解码服务启动失败");
    }
    const sessionRuleId = args.sourceMode === "stream" ? 0 : Number(prepared.ruleId) || 0;

    return new Promise((resolve, reject) => {
      const results: AsrChunkRecord[] = [];
      let done = false;
      let totalChunks = 0;
      let skippedSegments = 0;
      let failedChunks = 0;
      const activeSource =
        args.sourceMode === "stream"
          ? {
              sourceMode: "stream" as const,
              streamSource: args.streamSource,
              abortController: new AbortController()
            }
          : {
              sourceMode: "url" as const,
              audioUrl: args.audioUrl,
              backupUrls: Array.isArray(args.backupUrls) ? args.backupUrls : []
            };
      let sentSeq = 0;
      let ackedSeq = 0;
      let ackWaiter: (() => void) | null = null;
      let streamStarted = false;

      const wakeAck = (): void => {
        const fn = ackWaiter;
        ackWaiter = null;
        fn?.();
      };

      const cleanup = (): void => {
        if (sessionRuleId > 0) {
          cleanupTask(sessionRuleId).catch(() => {});
        }
      };
      const finish = <V>(callback: (value: V) => void, value: V): void => {
        if (done) return;
        done = true;
        if (activeSource.sourceMode === "stream") {
          activeSource.abortController.abort();
        }
        wakeAck();
        try {
          port.disconnect();
        } catch {
        }
        cleanup();
        callback(value);
      };

      if (signal) {
        signal.addEventListener("abort", () => {
          finish(reject, new Error("ASR 任务已中止"));
        }, { once: true });
      }

      const startStreamProducer = (): void => {
        if (activeSource.sourceMode !== "stream" || streamStarted || done) return;
        streamStarted = true;
        const { streamSource, abortController } = activeSource;
        void (async () => {
          try {
            const iterable = streamSource({ signal: abortController.signal });
            for await (const seg of iterable) {
              if (done || abortController.signal.aborted) {
                return;
              }
              if (seg.kind === "init") {
                port.postMessage({
                  action: ASR_STREAM_INIT_ACTION,
                  dataBase64: bytesToBase64(seg.bytes)
                });
                continue;
              }
              while (!done && sentSeq - ackedSeq >= MAX_STREAM_INFLIGHT_CHUNKS) {
                await new Promise<void>((r) => {
                  ackWaiter = r;
                });
              }
              if (done || abortController.signal.aborted) {
                return;
              }
              sentSeq += 1;
              port.postMessage({
                action: ASR_STREAM_CHUNK_ACTION,
                seq: sentSeq,
                dataBase64: bytesToBase64(seg.bytes)
              });
            }
            if (!done && !abortController.signal.aborted) {
              port.postMessage({ action: ASR_STREAM_END_ACTION });
            }
          } catch (error) {
            if (done || abortController.signal.aborted) {
              return;
            }
            const rawKind = isRecord(error) ? error.kind : undefined;
            const errKind: AsrFailureKind | undefined = isAsrFailureKind(rawKind) ? rawKind : undefined;
            try {
              port.postMessage({
                action: ASR_STREAM_ERROR_ACTION,
                error: getErrorMessage(error),
                ...(errKind ? { kind: errKind } : {})
              });
            } catch {
              finish(reject, error instanceof Error ? error : new Error(getErrorMessage(error)));
            }
          }
        })();
      };

      const port = chrome.runtime.connect({ name: ASR_DECODE_PORT_NAME });
      port.onMessage.addListener((rawMsg: unknown) => {
        if (done) return;
        const msg = parseAsrPortMessage(rawMsg);
        if (!msg) return;
        switch (msg.type) {
          case ASR_MSG_STREAM_READY:
            startStreamProducer();
            break;
          case ASR_MSG_STREAM_ACK:
            if (msg.seq > ackedSeq) {
              ackedSeq = msg.seq;
            }
            wakeAck();
            break;
          case ASR_MSG_PROGRESS:
            try {
              onProgress?.(msg.text);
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
            totalChunks = msg.totalChunks || results.length;
            skippedSegments = msg.skippedSegments;
            failedChunks = msg.failedChunks;
            results.sort((a, b) => a.index - b.index);
            finish(resolve, {
              results,
              totalChunks,
              skippedSegments,
              failedChunks,
              ...projectAsrFailureSummary(readAsrFailureSummary(msg))
            });
            break;
          case ASR_MSG_ERROR: {
            const error: Error & { code?: string; reason?: string; kind?: AsrFailureKind } = new Error(msg.error);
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
      });
      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        if (!done) {
          finish(reject, new Error("音频解码中断：后台连接已断开"));
        }
      });

      switch (activeSource.sourceMode) {
        case "stream":
          port.postMessage({
            action: ASR_DECODE_ACTION,
            task: {
              sourceMode: "stream",
              ...(trigger ? { trigger } : {})
            }
          });
          break;
        case "url":
          port.postMessage({
            action: ASR_DECODE_ACTION,
            task: {
              audioUrl: String(activeSource.audioUrl || "").trim(),
              backupUrls: activeSource.backupUrls,
              ...(trigger ? { trigger } : {})
            }
          });
          break;
        default: {
          const _exhaustive: never = activeSource;
          void _exhaustive;
        }
      }
    });
  };
}

export interface AsrProbeInput {
  type: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  language?: string;
}

const PROBE_DISCONNECTED_MESSAGE = "探针通道已断开（转写服务未就绪或已回收），请重试";
const PROBE_TIMEOUT_MESSAGE = `探针超时（${ASR_PROBE_TIMEOUT_MS / 1000} 秒无响应），请重试`;

export async function probeAsrProviderViaOffscreen(
  input: AsrProbeInput
): Promise<AsrProbeResult> {
  try {
    const ensured = await sendRuntimeMessage({ type: "ensure-offscreen-chat" });
    if (ensured?.ok === false) {
      return { ok: false, error: ensured.error || "转写服务启动失败" };
    }
  } catch {
  }
  const port = chrome.runtime.connect({ name: ASR_DECODE_PORT_NAME });
  try {
    return await withTimeout(
      waitProbeResult(port, input),
      ASR_PROBE_TIMEOUT_MS,
      new Error(PROBE_TIMEOUT_MESSAGE)
    );
  } catch (error) {
    return { ok: false, error: getErrorMessage(error) };
  } finally {
    try {
      port.disconnect();
    } catch {
    }
  }
}

function waitProbeResult(
  port: chrome.runtime.Port,
  input: AsrProbeInput
): Promise<AsrProbeResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    port.onMessage.addListener((rawMsg: unknown) => {
      if (settled) return;
      const msg = parseAsrProbeResultMessage(rawMsg);
      if (!msg) return;
      settled = true;
      resolve(msg.ok ? { ok: true } : { ok: false, error: msg.error || "转写请求失败" });
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      if (settled) return;
      settled = true;
      reject(new Error(PROBE_DISCONNECTED_MESSAGE));
    });
    port.postMessage({ action: ASR_PROBE_ACTION, task: { ...input } });
  });
}
