import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { resolveBiliAudio, type PlayurlTarget } from "./audio-source.js";
import type { OffscreenChunkHost, OffscreenChunkHostUrlArgs } from "./offscreen-bridge.page.js";

type ChunkOptions = Omit<OffscreenChunkHostUrlArgs, "sourceMode" | "audioUrl" | "backupUrls" | "streamSource">;

export async function runBiliAsrChunks(
  target: PlayurlTarget,
  host: OffscreenChunkHost,
  options: ChunkOptions,
  sourceTransport?: JsonTransport
) {
  options.onProgress?.("无字幕轨，正在获取音频流…");
  const source = await resolveBiliAudio(target, sourceTransport);
  options.onProgress?.("音频下载与解码中…");
  return host({
    ...options,
    sourceMode: "url",
    audioUrl: source.url ?? "",
    backupUrls: source.backupUrls
  });
}
