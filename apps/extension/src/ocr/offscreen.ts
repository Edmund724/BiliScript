import { Input, MP4, UrlSource, VideoSampleSink } from "mediabunny";
import type { OnnxRuntimeManager } from "../asr/onnx-runtime-manager.js";
import { isRecord } from "@biliscript/core/shared/record";
import {
  resolveOffscreenPortContext,
  type OffscreenPortContextInput
} from "../core/offscreen-port-context.js";
import { isRegion, isStart, isSpeechStart, type OcrRegion, type OcrEvent, type OcrStart, type SpeechStart } from "./protocol.js";
import type { OffscreenOfflineAsrRuntime } from "../asr/offscreen-offline-asr-runtime.js";
import { loadOcrModel } from "./model.js";
import { scanOcr } from "./engine.js";

async function openVideo({ urls, duration }: OcrStart, signal: AbortSignal) {
  for (const url of urls) {
    signal.throwIfAborted();
    const input = new Input({
      formats: [MP4],
      source: new UrlSource(url, {
        requestInit: { credentials: "omit", redirect: "error" },
        getRetryDelay: attempts => attempts === 0 ? 0.5 : null,
        parallelism: 1
      })
    });
    const close = () => {
      signal.removeEventListener("abort", close);
      input.dispose();
    };
    signal.addEventListener("abort", close, { once: true });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !await track.canDecode()) {
        close();
        continue;
      }
      const end = await track.computeDuration();
      const first = await track.getFirstTimestamp();
      if (!Number.isFinite(end) || end <= 0 || first > 0.5 || (duration && end < duration - 1.5)) {
        close();
        continue;
      }
      const sink = new VideoSampleSink(track);
      async function read(times: number[], visit: (frame: VideoFrame, at: number) => Promise<void>) {
        signal.throwIfAborted();
        let i = 0;
        for await (const sample of sink.samplesAtTimestamps(times.map(t => Math.max(first, t)))) {
          signal.throwIfAborted();
          const time = times[i++];
          if (!sample) throw new Error("采样帧缺失");
          try {
            if (time === undefined || Math.abs(sample.timestamp - time) > 0.5) throw new Error("视频帧时间不连续");
            const frame = sample.toVideoFrame();
            try {
              await visit(frame, time);
            } finally {
              frame.close();
            }
          } finally {
            sample.close();
          }
        }
        if (i !== times.length) throw new Error("视频流提前结束");
      }
      return { duration: end, read, close };
    } catch (error) {
      close();
      signal.throwIfAborted();
      if (url === urls.at(-1)) throw error;
    }
  }
  throw new Error("没有可完整解码的视频流");
}

function previewFrame(frame: VideoFrame): string {
  const scale = Math.min(1, 800 / Math.max(frame.displayWidth, frame.displayHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(frame.displayWidth * scale);
  canvas.height = Math.round(frame.displayHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("预览画面不可用");
  context.drawImage(frame, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.86);
}

export interface AttachOcrOptions {
  readonly onHeavyResourceLoaded?: (kind: string) => void;
  readonly loadModel?: typeof loadOcrModel;
}

export function attachOcr(
  input: OffscreenPortContextInput,
  runtime: OnnxRuntimeManager,
  withActivity: (run: () => Promise<void>) => Promise<void>,
  loadAsr: () => Promise<OffscreenOfflineAsrRuntime>,
  options: AttachOcrOptions = {}
) {
  const ctx = resolveOffscreenPortContext(input);
  const { port, signal } = ctx;
  let started = false;
  let answer: ((region: OcrRegion | null) => void) | undefined;
  const send = (message: OcrEvent) => {
    signal.throwIfAborted();
    ctx.post(message);
  };

  async function run(job: OcrStart | SpeechStart) {
    if (job.kind === "speech") {
      const { reviewSpeech } = await import("./speech.js");
      const result = await reviewSpeech(job, signal, loadAsr, send);
      send(result);
      return;
    }
    const model = await (options.loadModel ?? loadOcrModel)();
    if (!model) return send({ kind: "missing" });
    options.onHeavyResourceLoaded?.("ocr");
    const video = await openVideo(job, signal);
    try {
      let lastSecond = -1;
      let images: string[] = [];
      const lines = await scanOcr({
        runtime, model, signal, read: video.read, duration: video.duration,
        target: job.target,
        preview: lines => send({ kind: "preview", lines }),
        progress: seconds => {
          if (Math.floor(seconds) === lastSecond) return;
          lastSecond = Math.floor(seconds);
          send({ kind: "progress", seconds, duration: video.duration });
        },
        ...(options.onHeavyResourceLoaded
          ? { onHeavyResourceLoaded: options.onHeavyResourceLoaded }
          : {}),
        choose: async (from, to, times, emptySelection) => {
          if (!emptySelection) {
            images = [];
            await video.read(times, async frame => { images.push(previewFrame(frame)); });
          }
          return new Promise<OcrRegion | null>((resolve, reject) => {
            signal.throwIfAborted();
            const abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            answer = region => {
              signal.removeEventListener("abort", abort);
              resolve(region);
            };
            send({ kind: "choose", from, to, images, emptySelection });
          });
        }
      });
      send(lines === null ? { kind: "miss" } : { kind: "done", lines });
    } finally {
      video.close();
    }
  }

  const onMessage = (message: unknown) => {
    if (isRecord(message) && message.kind === "region" && answer && (message.region === null || isRegion(message.region))) {
      answer(message.region);
      answer = undefined;
    } else if (!started && (isStart(message) || isSpeechStart(message))) {
      started = true;
      void withActivity(() => run(message)).catch((error) => {
        if (!signal.aborted) {
          ctx.post({ kind: "failed" });
          ctx.onError(error);
        }
      });
    } else if (!started) send({ kind: "failed" });
  };
  port.onMessage.addListener(onMessage);
  ctx.onCleanup(() => {
    try {
      port.onMessage.removeListener(onMessage);
    } catch {
    }
  });
  send({ kind: "ready" });
}
