import { runAsrPipeline } from "../asr/pipeline.js";
import { runAsrPortSession } from "../asr/port-session.js";
import type { OffscreenChunkHost, OffscreenChunkHostResult } from "../asr/offscreen-bridge.page.js";
import type { AsrDecodePort } from "../asr/protocol.js";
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
        ...(args.onChunkResult !== undefined ? { onChunkResult: args.onChunkResult } : {}),
        ...(args.signal !== undefined ? { signal: args.signal } : {})
      },
      (sink) => {
        const messageListeners = new Set<(msg: unknown) => void>();
        const disconnectListeners = new Set<() => void>();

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
            sink.fail(new Error("音频解码中断：连接已关闭"));
          },
          postMessage(rawMsg: unknown) {
            sink.handleMessage(rawMsg);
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
