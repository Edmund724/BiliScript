import type { BiliContentKind } from "@biliscript/reader/shared/site";
import { mergeChunkResults } from "@biliscript/core/asr/pipeline";
import { runBiliAsrChunks } from "../asr/bili-chunks.js";
import { runAsrPortSession } from "../asr/port-session.js";
import type { OffscreenChunkHost, OffscreenChunkHostResult } from "../asr/offscreen-bridge.page.js";
import { normalizeAsrVideoMetadata, type AsrDecodePort, type AsrVideoMetadata } from "../asr/protocol.js";
import type { AgentBridgeSubtitleItem } from "./protocol.js";

export function createLoopbackChunkHost(
  decode: (task: unknown, port: AsrDecodePort) => Promise<void>,
  onCheckpointFailure?: () => void
): OffscreenChunkHost {
  return async function loopbackChunkHost(args): Promise<OffscreenChunkHostResult> {
    if (args.sourceMode !== "url") {
      throw new Error("Agent Bridge 后台 ASR 仅支持 URL 音频源");
    }
    return runAsrPortSession(
      {
        ...(args.onProgress !== undefined ? { onProgress: args.onProgress } : {}),
        ...(args.onStreamEvent !== undefined ? { onStreamEvent: args.onStreamEvent } : {}),
        ...(args.signal !== undefined ? { signal: args.signal } : {})
      },
      (sink) => {
        const messageListeners = new Set<(msg: unknown) => void>();
        const disconnectListeners = new Set<() => void>();

        const port: AsrDecodePort = {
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
          postMessage(rawMsg: unknown) {
            if (rawMsg && typeof rawMsg === "object" && "checkpointFailed" in rawMsg && rawMsg.checkpointFailed === true) {
              onCheckpointFailure?.();
            }
            sink.handleMessage(rawMsg);
          }
        };

        const videoMeta = normalizeAsrVideoMetadata(args.videoMeta);

        void Promise.resolve(
          decode(
            {
              sourceMode: "url",
              audioUrl: String(args.audioUrl || "").trim(),
              backupUrls: Array.isArray(args.backupUrls) ? args.backupUrls : [],
              ...(args.trigger ? { trigger: args.trigger } : {}),
              ...(args.recoveryId ? { recoveryId: args.recoveryId } : {}),
              ...(videoMeta ? { videoMeta } : {})
            },
            port
          )
        ).catch((error) => {
          sink.fail(error instanceof Error ? error : new Error(String(error)));
        });

        return () => {
          for (const listener of disconnectListeners) {
            try {
              listener();
            } catch {
            }
          }
          messageListeners.clear();
          disconnectListeners.clear();
        };
      }
    );
  };
}

export interface RunAgentBridgeOffscreenAsrInput {
  recoveryId?: string;
  onProgress?: (counts: { completed: number; total?: number; checkpointFailed?: true }) => void;
  bvid: string;
  realBvid?: string;
  cid: string;
  trigger?: "auto" | "manual";
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
  videoMeta?: AsrVideoMetadata;
}

export async function runAgentBridgeOffscreenAsr(
  input: RunAgentBridgeOffscreenAsrInput,
  decode: (task: unknown, port: AsrDecodePort) => Promise<void>
): Promise<AgentBridgeSubtitleItem[]> {
  const effectiveBvid =
    input.contentKind === "bangumi" || input.contentKind === "cheese"
      ? input.bvid
      : input.realBvid || input.bvid;
  const completed = new Set<number>();
  let total: number | undefined;
  let checkpointFailed = false;
  const report = () => input.onProgress?.({
    completed: completed.size, ...(total ? { total } : {}), ...(checkpointFailed ? { checkpointFailed: true } : {})
  });
  const host = createLoopbackChunkHost(decode, () => {
    checkpointFailed = true;
    report();
  });
  const { results, failedChunks, skippedSegments } = await runBiliAsrChunks({
    bvid: effectiveBvid,
    cid: input.cid,
    ...(input.contentKind !== undefined ? { contentKind: input.contentKind } : {}),
    ...(input.aid !== undefined ? { aid: input.aid } : {}),
    ...(input.epId !== undefined ? { epId: input.epId } : {}),
    ...(input.expectedDurationSec !== undefined ? { expectedDurationSec: input.expectedDurationSec } : {}),
    ...(input.isPreviewHint !== undefined ? { isPreviewHint: input.isPreviewHint } : {})
  }, host, {
    ...(input.recoveryId ? {
      recoveryId: input.recoveryId,
      onStreamEvent(event) {
        if (event.type === "slicing-done" && event.totalChunks > 0) total = event.totalChunks;
        else if (event.type === "chunk-result") completed.add(event.record.index);
        else return;
        report();
      }
    } : {}),
    ...(input.trigger ? { trigger: input.trigger } : {}),
    ...(input.videoMeta !== undefined ? { videoMeta: input.videoMeta } : {})
  });
  if (failedChunks || skippedSegments) {
    throw new Error("部分音频分片转写失败，请检查转写设置并核对已有进度。");
  }
  return mergeChunkResults(results).map((item) => ({
    from: Number(item.from) || 0,
    to: Number(item.to) || Number(item.from) || 0,
    content: String(item.content || "").trim()
  }));
}
