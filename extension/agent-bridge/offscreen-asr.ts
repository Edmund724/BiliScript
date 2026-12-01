import { runAsrPipeline } from "../asr/pipeline.js";
import type { AsrChunkRecord, OffscreenChunkHost, OffscreenChunkHostResult } from "../asr/offscreen-bridge.page.js";
import {
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_DONE,
  ASR_MSG_ERROR,
  ASR_MSG_PROGRESS,
  isAsrFailureKind,
  parseAsrChunkResult,
  projectAsrFailureSummary,
  readAsrFailureSummary
} from "../asr/protocol.js";
import type { AsrFailureKind } from "../asr/failure-kind.js";
import type { AsrDecodePort } from "../asr/protocol.js";
import type { AgentBridgeSubtitleItem } from "./protocol.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createLoopbackChunkHost(
  decode: (task: unknown, port: AsrDecodePort) => Promise<void>
): OffscreenChunkHost {
  return async function loopbackChunkHost(args): Promise<OffscreenChunkHostResult> {
    if (args.sourceMode !== "url") {
      throw new Error("Agent Bridge 后台 ASR 仅支持 URL 音频源");
    }
    return new Promise<OffscreenChunkHostResult>((resolve, reject) => {
      const results: AsrChunkRecord[] = [];
      let settled = false;
      const messageListeners = new Set<(msg: unknown) => void>();
      const disconnectListeners = new Set<() => void>();

      const finish = <V>(cb: (value: V) => void, value: V): void => {
        if (settled) return;
        settled = true;
        for (const listener of disconnectListeners) {
          try {
            listener();
          } catch {
          }
        }
        messageListeners.clear();
        disconnectListeners.clear();
        cb(value);
      };

      if (args.signal) {
        if (args.signal.aborted) {
          finish(reject, new Error("ASR 任务已中止"));
          return;
        }
        args.signal.addEventListener(
          "abort",
          () => finish(reject, new Error("ASR 任务已中止")),
          { once: true }
        );
      }

      const port = {
        name: "agent-bridge-loopback-asr",
        onMessage: {
          addListener(listener: (msg: unknown) => void) {
            messageListeners.add(listener);
          },
          removeListener(listener: (msg: unknown) => void) {
            messageListeners.delete(listener);
          }
        },
        onDisconnect: {
          addListener(listener: () => void) {
            disconnectListeners.add(listener);
          },
          removeListener(listener: () => void) {
            disconnectListeners.delete(listener);
          }
        },
        disconnect() {
          finish(reject, new Error("音频解码中断：连接已关闭"));
        },
        postMessage(rawMsg: unknown) {
          if (settled || !isRecord(rawMsg) || typeof rawMsg.type !== "string") return;
          switch (rawMsg.type) {
            case ASR_MSG_PROGRESS:
              try {
                args.onProgress?.(String(rawMsg.text || ""));
              } catch {
              }
              break;
            case ASR_MSG_CHUNK_RESULT: {
              const hasOverlap =
                rawMsg.overlapLeadSec !== undefined && Number.isFinite(Number(rawMsg.overlapLeadSec));
              const record: AsrChunkRecord = {
                index: Number(rawMsg.index) || 0,
                startSec: Number(rawMsg.startSec) || 0,
                durationSec: Number(rawMsg.durationSec) || 0,
                ...(hasOverlap ? { overlapLeadSec: Math.max(0, Number(rawMsg.overlapLeadSec)) } : {}),
                result: parseAsrChunkResult(rawMsg.result)
              };
              results.push(record);
              try {
                args.onChunkResult?.(record);
              } catch {
              }
              break;
            }
            case ASR_MSG_DONE:
              results.sort((a, b) => a.index - b.index);
              finish(resolve, {
                results,
                totalChunks: Number(rawMsg.totalChunks) || results.length,
                skippedSegments: Number(rawMsg.skippedSegments) || 0,
                failedChunks: Number(rawMsg.failedChunks) || 0,
                ...projectAsrFailureSummary(readAsrFailureSummary(rawMsg))
              });
              break;
            case ASR_MSG_ERROR: {
              const error: Error & { code?: string; reason?: string; kind?: AsrFailureKind } = new Error(
                typeof rawMsg.error === "string" && rawMsg.error ? rawMsg.error : "音频转写失败"
              );
              if (typeof rawMsg.code === "string" && rawMsg.code) error.code = rawMsg.code;
              if (typeof rawMsg.reason === "string" && rawMsg.reason) error.reason = rawMsg.reason;
              if (isAsrFailureKind(rawMsg.kind)) error.kind = rawMsg.kind;
              finish(reject, error);
              break;
            }
            default:
              break;
          }
        }
      } as unknown as AsrDecodePort;

      void Promise.resolve(
        decode(
          {
            sourceMode: "url",
            audioUrl: String(args.audioUrl || "").trim(),
            backupUrls: Array.isArray(args.backupUrls) ? args.backupUrls : [],
            ...(args.trigger ? { trigger: args.trigger } : {})
          },
          port
        )
      ).catch((error) => {
        finish(reject, error instanceof Error ? error : new Error(String(error)));
      });
    });
  };
}

export async function runAgentBridgeOffscreenAsr(
  input: { bvid: string; cid: string; trigger?: "auto" | "manual" },
  decode: (task: unknown, port: AsrDecodePort) => Promise<void>
): Promise<AgentBridgeSubtitleItem[]> {
  const items = await runAsrPipeline({
    bvid: input.bvid,
    cid: input.cid,
    ...(input.trigger ? { trigger: input.trigger } : {}),
    chunkHost: createLoopbackChunkHost(decode)
  });
  return items.map((item) => ({
    from: Number(item.from) || 0,
    to: Number(item.to) || Number(item.from) || 0,
    content: String(item.content || "").trim()
  }));
}
