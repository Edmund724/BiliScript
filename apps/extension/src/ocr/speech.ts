import { EncodedPacketSink, Input, MP4, UrlSource } from "mediabunny";
import { buildChunkPlan } from "@biliscript/core/asr/chunker";
import { ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES } from "@biliscript/core/asr/protocol";
import { streamAsrAudioChunks } from "@biliscript/core/asr/vad-pipeline";
import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/offline-asr-model";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { reviewPictureSubtitles, reviewWindows } from "@biliscript/core/subtitle/speech-review";
import type { OffscreenOfflineAsrRuntime } from "../asr/offscreen-offline-asr-runtime.js";
import type { OfflineAsrEngine } from "../asr/offline-asr-engine.js";
import type { OcrEvent, SpeechStart } from "./protocol.js";

async function* decode(sink: EncodedPacketSink, config: AudioDecoderConfig, from: number, to: number, signal: AbortSignal) {
  const rate = 16000;
  for (let start = from; start < to; start += 15) {
    signal.throwIfAborted();
    const end = Math.min(to, start + 15);
    const length = Math.round((end - start) * rate);
    if (!length) break;
    const context = new OfflineAudioContext(1, length, rate);
    let through = start;
    let failure: unknown;
    const decoder = new AudioDecoder({
      error(error) { failure = error; },
      output(frame) {
        try {
          const timestamp = frame.timestamp / 1e6;
          if (timestamp - through > 0.1) throw new Error("音频时间不连续");
          const buffer = context.createBuffer(frame.numberOfChannels, frame.numberOfFrames, frame.sampleRate);
          through = timestamp + buffer.duration;
          if (through <= start) return;
          for (let i = 0; i < buffer.numberOfChannels; i++) {
            frame.copyTo(buffer.getChannelData(i), { format: "f32-planar", planeIndex: i });
          }
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.start(Math.max(0, timestamp - start), Math.max(0, start - timestamp));
        } catch (error) {
          failure = error;
        } finally {
          frame.close();
        }
      }
    });
    try {
      decoder.configure(config);
      const first = await sink.getPacket(Math.max(0, start - 0.1));
      for await (const packet of sink.packets(first ?? undefined)) {
        if (packet.timestamp >= end) break;
        signal.throwIfAborted();
        if (failure) throw failure;
        decoder.decode(packet.toEncodedAudioChunk());
      }
      await decoder.flush();
      if (failure) throw failure;
    } finally {
      if (decoder.state !== "closed") decoder.close();
    }
    if (through < end - 0.1) throw new Error("音频提前结束");
    yield (await context.startRendering()).getChannelData(0);
  }
}

async function recognize(
  job: SpeechStart, input: Input, engine: OfflineAsrEngine, signal: AbortSignal, send: (event: OcrEvent) => void
) {
  const track = await input.getPrimaryAudioTrack();
  const config = await track?.getDecoderConfig();
  if (!track || !config) throw new Error("缺少音轨");
  const end = await track.getDurationFromMetadata() || await track.computeDuration();
  if (!Number.isFinite(end) || end < job.duration - 1.5) throw new Error("音轨不完整");
  const duration = Math.min(end, job.duration);
  const sink = new EncodedPacketSink(track);
  const windows = reviewWindows(job.lines, duration, job.mode);
  const total = windows.reduce((n, w) => n + w.to - w.from, 0);
  const tokens: SubtitleBodyItem[] = [];
  let completed = 0;
  for (const window of windows) {
    signal.throwIfAborted();
    await streamAsrAudioChunks(decode(sink, config, window.from, window.to, signal), {
      mode: "fixed", plan: buildChunkPlan("builtin-offline"), skipWavEncode: true, allowSilentWindow: true,
      async decodeSegment(pcm) {
        if (!(pcm instanceof Float32Array)) throw new Error("音频解码失败");
        return pcm;
      },
      async onChunk({ startSec, durationSec, overlapLeadSec, pcm16k }) {
        signal.throwIfAborted();
        if (!pcm16k) throw new Error("音频分片缺失");
        if (!startSec) send({ kind: "progress", seconds: completed, duration: total });
        const result = await engine.transcribeChunk(pcm16k, { signal });
        signal.throwIfAborted();
        const offset = window.from + startSec;
        const seam = offset + overlapLeadSec / 2;
        while (tokens.length && (tokens.at(-1)?.from ?? 0) >= seam) tokens.pop();
        for (const token of result.tokens ?? []) {
          const from = offset + token.startSec;
          if (from < seam || from >= window.to) continue;
          tokens.push({
            from, to: Math.min(window.to, offset + token.endSec),
            content: (token.hasLeadingBoundary ? " " : "") + token.text
          });
        }
        send({ kind: "progress", seconds: Math.min(total, completed + startSec + durationSec), duration: total });
      }
    });
    completed += window.to - window.from;
  }
  signal.throwIfAborted();
  return reviewPictureSubtitles(job.lines, tokens, duration, job.mode, "token");
}

export async function reviewSpeech(
  job: SpeechStart, signal: AbortSignal, loadAsr: () => Promise<OffscreenOfflineAsrRuntime>,
  send: (event: OcrEvent) => void
): Promise<OcrEvent> {
  const complete = (lines: SubtitleBodyItem[]): OcrEvent =>
    lines.some(line => line.speechReview) ? { kind: "done", lines } : { kind: "miss" };
  if ("cached" in job) return complete(reviewPictureSubtitles(job.lines, job.cached, job.duration, job.mode, "sentence"));
  const runtime = await loadAsr();
  const engine = runtime.engineRegistry.getByModelId(BUILTIN_OFFLINE_ASR_MODEL_ID);
  if (!engine || !await engine.isModelInstalled()) return { kind: "missing" };
  let received = 0;
  for (const url of job.urls) {
    signal.throwIfAborted();
    const source = new UrlSource(url, {
      requestInit: { credentials: "omit", redirect: "error" },
      maxCacheSize: 8 * 1024 * 1024, parallelism: 1, getRetryDelay: () => null
    });
    const input = new Input({ formats: [MP4], source });
    const close = () => input.dispose();
    source.on("read", ({ start, end }) => {
      received += end - start;
      if (received > ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES) close();
    });
    signal.addEventListener("abort", close, { once: true });
    let started = false;
    try {
      return complete(await recognize(job, input, engine, signal, event => {
        started = true;
        send(event);
      }));
    } catch {
      signal.throwIfAborted();
      if (started || received > ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES) break;
    } finally {
      signal.removeEventListener("abort", close);
      close();
    }
  }
  return { kind: "failed" };
}
