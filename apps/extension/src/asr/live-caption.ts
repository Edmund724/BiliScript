import { parseLiveRoomId } from "@biliscript/core/bilibili/video-id-shared";
import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { computeCenteredFrameRms, createEnergyVadScorer, type VadFrameScorer } from "@biliscript/core/asr/energy-vad";
import {
  DEFAULT_VAD_NEG_THRESHOLD, DEFAULT_VAD_SPEECH_THRESHOLD,
  VAD_FRAME_SAMPLES, VAD_SAMPLE_RATE, findLowestProbabilityValleyFrame
} from "@biliscript/core/asr/vad-segmenter";
import { MAX_PENDING_CAPTION_PACKETS } from "./live-caption-protocol.js";
import type { OfflineAsrEngine } from "./offline-asr-engine.js";
import type { OffscreenOfflineAsrRuntime } from "./offscreen-offline-asr-runtime.js";
import type { SileroVadRunner } from "./silero-vad.js";

const MAX_WINDOW = 8 * VAD_SAMPLE_RATE;
const PRE_ROLL = 4 * VAD_FRAME_SAMPLES;
const VALLEY_SEARCH = 2 * VAD_SAMPLE_RATE;
const FIRST_DRAFT = 12 * VAD_FRAME_SAMPLES;
const DRAFT_INTERVAL = 15 * VAD_FRAME_SAMPLES;
const FINAL_SILENCE = 15 * VAD_FRAME_SAMPLES;
const MAX_DRAFT_LAG_MS = 96;
const MAX_PACKET = 8192;

interface AudioPacket {
  readonly pcm: Int16Array;
  readonly sentAt: number;
}

function quietCut(window: Float32Array): number {
  const step = VAD_SAMPLE_RATE / 100;
  const start = MAX_WINDOW - VALLEY_SEARCH;
  const valley = findLowestProbabilityValleyFrame(i => {
    const from = start + i * step;
    return computeCenteredFrameRms(window.subarray(from, from + step));
  }, 0, VALLEY_SEARCH / step - 1);
  return start + valley * step + step / 2;
}

function decodePacket(message: unknown): AudioPacket {
  if (!message || typeof message !== "object" || !("kind" in message) || message.kind !== "audio" ||
      !("sentAt" in message) || typeof message.sentAt !== "number" || !Number.isFinite(message.sentAt) ||
      !("data" in message) || typeof message.data !== "string" || !message.data ||
      message.data.length > Math.ceil(MAX_PACKET * 2 / 3) * 4) {
    throw new Error("无效的直播音频包");
  }
  const pcm = new Int16Array(base64ToBytes(message.data).buffer);
  if (!pcm.length || pcm.length > MAX_PACKET) throw new Error("直播音频包长度异常");
  return { pcm, sentAt: message.sentAt };
}

function createStream(
  engine: OfflineAsrEngine,
  scorer: VadFrameScorer,
  signal: AbortSignal,
  port: chrome.runtime.Port
) {
  const window = new Float32Array(MAX_WINDOW + VAD_FRAME_SAMPLES);
  const frame = new Float32Array(VAD_FRAME_SAMPLES);
  let buffered = 0;
  let end = 0;
  let speaking = false;
  let silence = 0;
  let next = 0;
  let draft = "";

  async function recognize(count: number, final: boolean) {
    const result = await engine.transcribeChunk(window.subarray(0, count), { language: "zh", signal });
    signal.throwIfAborted();
    const text = result.text.trim();
    if (!final && (!text || text === draft)) return;
    if (text || draft) port.postMessage({ kind: "caption", text, final });
    draft = final ? "" : text;
  }

  async function processFrame(sentAt: number) {
    const probability = await scorer.scoreFrame(frame);
    signal.throwIfAborted();
    window.set(frame, end);
    end += frame.length;
    if (!speaking) {
      if (probability < DEFAULT_VAD_SPEECH_THRESHOLD) {
        if (end > PRE_ROLL) {
          window.copyWithin(0, end - PRE_ROLL, end);
          end = PRE_ROLL;
        }
        return;
      }
      speaking = true;
      silence = 0;
      next = end + FIRST_DRAFT;
    }

    silence = probability < DEFAULT_VAD_NEG_THRESHOLD ? silence + frame.length : 0;
    if (silence >= FINAL_SILENCE || (end >= MAX_WINDOW - VALLEY_SEARCH && silence >= 3 * VAD_FRAME_SAMPLES)) {
      await recognize(end, true);
      speaking = false;
      end = 0;
      return;
    }
    if (end >= MAX_WINDOW) {
      const cut = quietCut(window);
      await recognize(cut, true);
      window.copyWithin(0, cut, end);
      end -= cut;
      next = FIRST_DRAFT;
      return;
    }
    if (end >= next && Date.now() - sentAt <= MAX_DRAFT_LAG_MS) {
      await recognize(end, false);
      next = end + DRAFT_INTERVAL;
    }
  }

  return async ({ pcm, sentAt }: AudioPacket) => {
    for (const sample of pcm) {
      frame[buffered++] = sample / 32768;
      if (buffered !== frame.length) continue;
      buffered = 0;
      await processFrame(sentAt);
    }
  };
}

async function listen(
  port: chrome.runtime.Port, signal: AbortSignal, accept: ReturnType<typeof createStream>
): Promise<void> {
  const queue: AudioPacket[] = [];
  let wake: (() => void) | undefined;
  let failed = false;
  function receive(message: unknown) {
    try {
      if (queue.length >= MAX_PENDING_CAPTION_PACKETS) throw new Error("直播音频积压");
      queue.push(decodePacket(message));
    } catch {
      failed = true;
    }
    wake?.();
  }
  const stop = () => wake?.();
  signal.addEventListener("abort", stop);
  port.onMessage.addListener(receive);
  try {
    port.postMessage({ kind: "ready" });
    while (!signal.aborted) {
      if (failed) throw new Error("直播音频流中断");
      const packet = queue.shift();
      if (!packet) {
        await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
        continue;
      }
      await accept(packet);
      signal.throwIfAborted();
      port.postMessage({ kind: "ack" });
    }
  } finally {
    port.onMessage.removeListener(receive);
    signal.removeEventListener("abort", stop);
  }
}

export async function runLiveCaption(
  port: chrome.runtime.Port,
  signal: AbortSignal,
  loadRuntime: () => Promise<OffscreenOfflineAsrRuntime>,
  loadVad: () => Promise<SileroVadRunner>
): Promise<void> {
  const url = port.sender?.url;
  if (!url?.startsWith("https://live.bilibili.com/") || !parseLiveRoomId(url)) {
    throw new Error("直播间来源无效");
  }
  const runtime = await loadRuntime();
  const engine = runtime.resolveEngine();
  if (!engine || !await engine.isModelInstalled()) {
    if (!signal.aborted) port.postMessage({ kind: "missing" });
    return;
  }
  signal.throwIfAborted();
  await engine.warmUp?.({ signal });
  signal.throwIfAborted();
  const scorer = await loadVad().then(vad => vad.createScorer({ signal })).catch(() => {
    signal.throwIfAborted();
    return createEnergyVadScorer();
  });
  try {
    signal.throwIfAborted();
    await listen(port, signal, createStream(engine, scorer, signal, port));
  } finally {
    await scorer.dispose();
  }
}
