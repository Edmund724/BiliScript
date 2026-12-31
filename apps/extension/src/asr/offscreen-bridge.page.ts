import { sendRuntimeMessage, sendOffloadMessage } from "../shared/messaging.js";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { getErrorMessage, withTimeout } from "@biliscript/core/shared/error-helpers";
import { openOffscreenPort, type OffscreenPortConnection } from "../core/offscreen-port-client.js";
import {
  ASR_DECODE_PORT_NAME,
  ASR_DECODE_ACTION,
  ASR_STREAM_INIT_ACTION,
  ASR_STREAM_CHUNK_ACTION,
  ASR_STREAM_END_ACTION,
  ASR_STREAM_ERROR_ACTION,
  ASR_TASK_PREPARE,
  ASR_TASK_CLEANUP,
  ASR_PROBE_ACTION,
  ASR_MSG_PROBE_RESULT,
  ASR_PROBE_TIMEOUT_MS,
  isAsrFailureKind,
  normalizeAsrVideoMetadata
} from "./protocol.js";
import { ASR_ABORTED_MESSAGE, runAsrPortSession } from "./port-session.js";
import type {
  AsrChunkStreamEvent,
  AsrPortSessionResult,
  AsrPortSessionSink
} from "./port-session.js";
import type { AsrFailureKind } from "@biliscript/core/asr/failure-kind";
import type { OffloadTaskResponse } from "../shared/messaging-protocol.js";
import type { AsrTriggerMode, AsrProbeResultMessage, AsrRetryChunk, AsrVideoMetadata } from "./protocol.js";

export type { AsrChunkResult } from "./protocol.js";
export type { AsrChunkQueuedMeta, AsrChunkRecord, AsrChunkStreamEvent } from "./port-session.js";

export type AsrProbeResult =
  | { ok: true; message?: string; backend?: "wasm" }
  | { ok: false; error: string };

export type PushedAudioSegment =
  | { kind: "init"; bytes: Uint8Array }
  | { kind: "chunk"; bytes: Uint8Array };

export type AudioStreamSource = (ctx: {
  signal: AbortSignal;
}) => AsyncIterable<PushedAudioSegment>;

interface OffscreenChunkHostBaseArgs {
  recoveryId?: string;
  retryChunks?: AsrRetryChunk[];
  trigger?: AsrTriggerMode;
  videoMeta?: AsrVideoMetadata;
  onProgress?: (message: string) => void;
  onStreamEvent?: (event: AsrChunkStreamEvent) => void;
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

export type OffscreenChunkHostResult = AsrPortSessionResult;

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

function parseAsrProbeResultMessage(raw: unknown): AsrProbeResultMessage | null {
  if (!isRecord(raw) || raw.type !== ASR_MSG_PROBE_RESULT || typeof raw.ok !== "boolean") {
    return null;
  }
  if (raw.ok) {
    const backend = raw.backend === "wasm" ? raw.backend : undefined;
    return {
      type: ASR_MSG_PROBE_RESULT,
      ok: true,
      ...(typeof raw.message === "string" && raw.message ? { message: raw.message } : {}),
      ...(backend !== undefined ? { backend } : {})
    };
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

function createStreamPusher(streamSource: AudioStreamSource) {
  const abortController = new AbortController();
  let sentSeq = 0;
  let ackedSeq = 0;
  let ackWaiter: (() => void) | null = null;
  let started = false;

  const wakeAck = (): void => {
    const fn = ackWaiter;
    ackWaiter = null;
    fn?.();
  };

  return {
    onAck(seq: number): void {
      if (seq > ackedSeq) {
        ackedSeq = seq;
      }
      wakeAck();
    },
    abort(): void {
      abortController.abort();
      wakeAck();
    },
    start(port: OffscreenPortConnection, sink: AsrPortSessionSink): void {
      if (started || sink.isSettled()) return;
      started = true;
      void (async () => {
        try {
          const iterable = streamSource({ signal: abortController.signal });
          for await (const seg of iterable) {
            if (sink.isSettled() || abortController.signal.aborted) {
              return;
            }
            if (seg.kind === "init") {
              port.postMessage({
                action: ASR_STREAM_INIT_ACTION,
                dataBase64: bytesToBase64(seg.bytes)
              });
              continue;
            }
            while (!sink.isSettled() && sentSeq - ackedSeq >= MAX_STREAM_INFLIGHT_CHUNKS) {
              await new Promise<void>((r) => {
                ackWaiter = r;
              });
            }
            if (sink.isSettled() || abortController.signal.aborted) {
              return;
            }
            sentSeq += 1;
            port.postMessage({
              action: ASR_STREAM_CHUNK_ACTION,
              seq: sentSeq,
              dataBase64: bytesToBase64(seg.bytes)
            });
          }
          if (!sink.isSettled() && !abortController.signal.aborted) {
            port.postMessage({ action: ASR_STREAM_END_ACTION });
          }
        } catch (error) {
          if (sink.isSettled() || abortController.signal.aborted) {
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
            sink.fail(error instanceof Error ? error : new Error(getErrorMessage(error)));
          }
        }
      })();
    }
  };
}

export function createOffscreenChunkHost(deps: OffscreenChunkHostDeps = {}): OffscreenChunkHost {
  const prepare = deps.prepare || (() => sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_PREPARE }));
  const prepareStream =
    deps.prepareStream ||
    (async (): Promise<OffloadTaskResponse> => {
      const resp = await sendRuntimeMessage({ type: "ensure-offscreen" });
      if (resp?.ok === false) {
        return { ok: false, error: resp.error || "音频解码服务启动失败" };
      }
      return { ok: true, ruleId: 0 };
    });
  const cleanupTask = deps.cleanup || ((ruleId) => sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_CLEANUP, ruleId }));
  return async function offscreenChunkHost(
    args: OffscreenChunkHostArgs
  ): Promise<OffscreenChunkHostResult> {
    const { trigger, onProgress, onStreamEvent, signal } = args;
    const videoMeta = normalizeAsrVideoMetadata(args.videoMeta);
    if (signal?.aborted) {
      throw new Error(ASR_ABORTED_MESSAGE);
    }
    const prepared = args.sourceMode === "stream" ? await prepareStream() : await prepare();
    if (!prepared?.ok) {
      throw new Error(prepared?.error || "音频解码服务启动失败");
    }
    const sessionRuleId = args.sourceMode === "stream" ? 0 : Number(prepared.ruleId) || 0;
    let cleanedUp = false;
    const cleanup = (): void => {
      if (cleanedUp || sessionRuleId <= 0) return;
      cleanedUp = true;
      cleanupTask(sessionRuleId).catch(() => {});
    };

    const streamPusher = args.sourceMode === "stream" ? createStreamPusher(args.streamSource) : null;
    let onStreamReady: (() => void) | undefined;
    let connection: OffscreenPortConnection | undefined;

    try {
      try {
        connection = await openOffscreenPort({
          name: ASR_DECODE_PORT_NAME,
          policy: "idempotent",
          ...(signal ? { signal } : {})
        });
      } catch (error) {
        if (signal?.aborted) throw new Error(ASR_ABORTED_MESSAGE);
        throw error;
      }
      if (signal?.aborted) throw new Error(ASR_ABORTED_MESSAGE);
      const port = connection;
      return await runAsrPortSession(
        {
          ...(onProgress !== undefined ? { onProgress } : {}),
          ...(onStreamEvent !== undefined ? { onStreamEvent } : {}),
          ...(signal !== undefined ? { signal } : {}),
          ...(streamPusher
            ? {
                onStreamReady: () => onStreamReady?.(),
                onStreamAck: (seq) => streamPusher.onAck(seq)
              }
            : {})
        },
        (sink) => {
          if (streamPusher) {
            onStreamReady = () => streamPusher.start(port, sink);
          }

          const offMessage = port.onMessage((rawMsg: unknown) => {
            sink.handleMessage(rawMsg);
          });
          const offDisconnect = port.onDisconnect((reason) => {
            if (signal?.aborted || reason === "aborted") return;
            sink.fail(new Error("音频解码中断：后台连接已断开"));
          });

          port.postMessage({
            action: ASR_DECODE_ACTION,
            task: {
              ...(args.sourceMode === "stream"
                ? { sourceMode: "stream" }
                : {
                    audioUrl: String(args.audioUrl || "").trim(),
                    backupUrls: Array.isArray(args.backupUrls) ? args.backupUrls : []
                  }),
              ...(args.retryChunks !== undefined ? { retryChunks: args.retryChunks } : {}),
              ...(args.recoveryId ? { recoveryId: args.recoveryId } : {}),
              ...(trigger ? { trigger } : {}),
              ...(videoMeta ? { videoMeta } : {})
            }
          });

          return () => {
            streamPusher?.abort();
            offMessage();
            offDisconnect();
            port.close();
            cleanup();
          };
        }
      );
    } finally {
      connection?.close();
      cleanup();
    }
  };
}

export interface AsrProbeInput {
  presetId?: string;
  type: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  language?: string;
  streaming?: boolean;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
}

const PROBE_DISCONNECTED_MESSAGE = "探针通道已断开（转写服务未就绪或已回收），请重试";
const PROBE_TIMEOUT_MESSAGE = `探针超时（${ASR_PROBE_TIMEOUT_MS / 1000} 秒无响应），请重试`;

export async function probeAsrProviderViaOffscreen(
  input: AsrProbeInput
): Promise<AsrProbeResult> {
  try {
    const ensured = await sendRuntimeMessage({ type: "ensure-offscreen" });
    if (ensured?.ok === false) {
      return { ok: false, error: ensured.error || "转写服务启动失败" };
    }
  } catch {
  }
  let connection: OffscreenPortConnection;
  try {
    connection = await openOffscreenPort({
      name: ASR_DECODE_PORT_NAME,
      policy: "idempotent"
    });
  } catch (error) {
    return { ok: false, error: getErrorMessage(error) };
  }
  try {
    return await withTimeout(
      waitProbeResult(connection, input),
      ASR_PROBE_TIMEOUT_MS,
      new Error(PROBE_TIMEOUT_MESSAGE)
    );
  } catch (error) {
    return { ok: false, error: getErrorMessage(error) };
  } finally {
    connection.close();
  }
}

function waitProbeResult(
  port: OffscreenPortConnection,
  input: AsrProbeInput
): Promise<AsrProbeResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let offMessage: (() => void) | undefined;
    let offDisconnect: (() => void) | undefined;
    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      offMessage?.();
      offDisconnect?.();
      return true;
    };
    offMessage = port.onMessage((rawMsg: unknown) => {
      if (settled) return;
      const msg = parseAsrProbeResultMessage(rawMsg);
      if (!msg) return;
      settle();
      if (msg.ok) {
        resolve({
          ok: true,
          ...(msg.message !== undefined ? { message: msg.message } : {}),
          ...(msg.backend !== undefined ? { backend: msg.backend } : {})
        });
      } else {
        resolve({ ok: false, error: msg.error || "转写请求失败" });
      }
    });
    offDisconnect = port.onDisconnect(() => {
      if (!settle()) return;
      reject(new Error(PROBE_DISCONNECTED_MESSAGE));
    });
    port.postMessage({ action: ASR_PROBE_ACTION, task: { ...input } });
  });
}
