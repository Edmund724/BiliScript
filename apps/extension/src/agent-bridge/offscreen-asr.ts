import type { BiliContentKind } from "@biliscript/reader/shared/site";
import { runAsrPipeline } from "../asr/pipeline.js";
import { runAsrPortSession } from "../asr/port-session.js";
import type { OffscreenChunkHost, OffscreenChunkHostResult } from "../asr/offscreen-bridge.page.js";
import { normalizeAsrVideoMetadata, type AsrDecodePort, type AsrVideoMetadata } from "../asr/protocol.js";
import type { AgentBridgeSubtitleItem } from "./protocol.js";

export function createLoopbackChunkHost(
  decode: (task: unknown, port: AsrDecodePort) => Promise<void>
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
  const items = await runAsrPipeline({
    bvid: effectiveBvid,
    cid: input.cid,
    ...(input.trigger ? { trigger: input.trigger } : {}),
    ...(input.contentKind !== undefined ? { contentKind: input.contentKind } : {}),
    ...(input.aid !== undefined ? { aid: input.aid } : {}),
    ...(input.epId !== undefined ? { epId: input.epId } : {}),
    ...(input.expectedDurationSec !== undefined ? { expectedDurationSec: input.expectedDurationSec } : {}),
    ...(input.isPreviewHint !== undefined ? { isPreviewHint: input.isPreviewHint } : {}),
    ...(input.videoMeta !== undefined ? { videoMeta: input.videoMeta } : {}),
    chunkHost: createLoopbackChunkHost(decode)
  });
  return items.map((item) => ({
    from: Number(item.from) || 0,
    to: Number(item.to) || Number(item.from) || 0,
    content: String(item.content || "").trim()
  }));
}
