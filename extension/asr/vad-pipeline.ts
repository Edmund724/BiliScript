import { encodeWav, resolveChunkPlan, type AudioChunkPlan, type AudioChunkPlanInput, type ChunkSpec } from "./chunker.js";
import { createEnergyVadScorer, type VadFrameScorer } from "./energy-vad.js";
import {
  VAD_FRAME_SAMPLES,
  VAD_SAMPLE_RATE,
  createStreamingVadSegmenter,
  type VadSpeechSegment
} from "./vad-segmenter.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { ASR_PENDING_CHUNKS_LIMIT_MESSAGE, type TranscriptionResult } from "./protocol.js";

export function hasResultTimestamps(result: TranscriptionResult | null | undefined): boolean {
  if (!result) {
    return false;
  }
  if (Array.isArray(result.segments) && result.segments.length > 0) {
    return true;
  }
  if (Array.isArray(result.words) && result.words.length > 0) {
    return true;
  }
  return false;
}

export function isTimestamplessTextResult(result: TranscriptionResult | null | undefined): boolean {
  if (!result) {
    return false;
  }
  return String(result.text || "").trim().length > 0 && !hasResultTimestamps(result);
}

export interface WavChunk extends ChunkSpec {
  wavBlob: Blob;
  pcm16k?: Float32Array;
}

interface StreamAsrAudioChunksBaseOptions {
  readonly decodeSegment: (segment: unknown) => Promise<Float32Array>;
  readonly onChunk: (chunk: WavChunk) => boolean | void | Promise<boolean | void>;
  readonly skipWavEncode?: boolean;
  readonly decodeRetries?: number;
  readonly skipFailedSegments?: boolean;
  readonly isAbortError?: (error: unknown) => boolean;
}

type VadScorerFactory = () => Promise<VadFrameScorer> | VadFrameScorer;

export type StreamAsrAudioChunksOptions = StreamAsrAudioChunksBaseOptions &
  (
    | { readonly mode: "fixed"; readonly plan: AudioChunkPlanInput }
    | { readonly mode: "vad"; readonly createScorer?: VadScorerFactory }
    | {
        readonly mode: "adaptive-vad";
        readonly plan: AudioChunkPlanInput;
        readonly createScorer?: VadScorerFactory;
        readonly onFirstChunkProbe: (firstChunk: WavChunk) => Promise<boolean>;
      }
  );

export interface StreamAsrAudioChunksResult {
  readonly totalChunks: number;
  readonly totalDurationSec: number;
  readonly skippedSegments: number;
  readonly vadBackend: VadFrameScorer["kind"] | null;
}

const SAMPLE_RATE = VAD_SAMPLE_RATE;
const SOFT_CUT_LOOKBACK_SEC = 8;
const SOFT_CUT_WINDOW_SEC = 0.28;
const SOFT_CUT_STEP_SEC = 0.02;
const SILENCE_RMS_THRESHOLD = 0.008;
const SILENCE_MEDIAN_RATIO = 0.15;
const FALLBACK_OVERLAP_SEC = 1.5;
const SILENT_PEAK_THRESHOLD = 0.001;

function decideAudioChunkCut(chunkSamplesBuf: Float32Array): { cutSamples: number; nextOverlapSamples: number } {
  const targetSamples = chunkSamplesBuf.length;
  const winSamples = Math.max(1, Math.round(SOFT_CUT_WINDOW_SEC * SAMPLE_RATE));
  const stepSamples = Math.max(1, Math.round(SOFT_CUT_STEP_SEC * SAMPLE_RATE));
  const fallbackOverlapSamples = Math.max(0, Math.round(FALLBACK_OVERLAP_SEC * SAMPLE_RATE));

  if (targetSamples <= fallbackOverlapSamples * 2 || targetSamples < winSamples * 2) {
    return { cutSamples: targetSamples, nextOverlapSamples: 0 };
  }

  const blockRms: number[] = [];
  for (let pos = 0; pos + winSamples <= targetSamples; pos += winSamples) {
    let sumSq = 0;
    for (let j = pos; j < pos + winSamples; j += 1) {
      const v = chunkSamplesBuf[j] ?? 0;
      sumSq += v * v;
    }
    blockRms.push(Math.sqrt(sumSq / winSamples));
  }
  blockRms.sort((a, b) => a - b);
  const midIdx = Math.floor(blockRms.length / 2);
  const medianRms =
    blockRms.length === 0
      ? 0
      : blockRms.length % 2 === 1
        ? (blockRms[midIdx] ?? 0)
        : ((blockRms[midIdx - 1] ?? 0) + (blockRms[midIdx] ?? 0)) / 2;

  const lookbackSamples = Math.min(targetSamples, Math.round(SOFT_CUT_LOOKBACK_SEC * SAMPLE_RATE));
  const searchStart = targetSamples - lookbackSamples;
  if (lookbackSamples < winSamples) {
    return { cutSamples: targetSamples, nextOverlapSamples: 0 };
  }

  const prefixSq = new Float64Array(lookbackSamples + 1);
  for (let i = 0; i < lookbackSamples; i += 1) {
    const v = chunkSamplesBuf[searchStart + i] ?? 0;
    prefixSq[i + 1] = (prefixSq[i] ?? 0) + v * v;
  }

  const offsets: number[] = [];
  const rmsValues: number[] = [];
  let minRms = Infinity;
  for (let offset = 0; offset + winSamples <= lookbackSamples; offset += stepSamples) {
    const sumSq = Math.max(0, (prefixSq[offset + winSamples] ?? 0) - (prefixSq[offset] ?? 0));
    const rms = Math.sqrt(sumSq / winSamples);
    offsets.push(offset);
    rmsValues.push(rms);
    if (rms < minRms) {
      minRms = rms;
    }
  }

  const effectiveThreshold = Math.max(SILENCE_RMS_THRESHOLD, medianRms * SILENCE_MEDIAN_RATIO);
  if (rmsValues.length > 0 && minRms < effectiveThreshold) {
    const valleyCutoff = Math.min(effectiveThreshold, Math.max(minRms * 1.05, minRms + 1e-6));
    let bestStart = -1;
    let bestEnd = -1;
    let bestContainsMin = false;
    let bestLen = -1;

    let i = 0;
    while (i < rmsValues.length) {
      const cur = rmsValues[i];
      if (cur !== undefined && cur < effectiveThreshold && cur <= valleyCutoff) {
        const rStart = i;
        let containsMin = false;
        while (i < rmsValues.length) {
          const val = rmsValues[i];
          if (val === undefined || !(val < effectiveThreshold && val <= valleyCutoff)) {
            break;
          }
          if (val <= minRms + 1e-9) {
            containsMin = true;
          }
          i += 1;
        }
        const rEnd = i - 1;
        const rLen = rEnd - rStart + 1;
        const better =
          (containsMin && !bestContainsMin) ||
          (containsMin === bestContainsMin && rLen >= bestLen);
        if (better) {
          bestStart = rStart;
          bestEnd = rEnd;
          bestContainsMin = containsMin;
          bestLen = rLen;
        }
      } else {
        i += 1;
      }
    }

    const startOff = bestStart >= 0 ? offsets[bestStart] : undefined;
    const endOff = bestEnd >= 0 ? offsets[bestEnd] : undefined;
    if (startOff !== undefined && endOff !== undefined) {
      const valleyLeft = searchStart + startOff;
      const valleyRight = searchStart + endOff + winSamples;
      const cutSamples = Math.max(1, Math.min(targetSamples, Math.round((valleyLeft + valleyRight) / 2)));
      return { cutSamples, nextOverlapSamples: 0 };
    }
  }

  return {
    cutSamples: targetSamples,
    nextOverlapSamples: Math.min(fallbackOverlapSamples, targetSamples - 1)
  };
}

class SlidingPcmBuffer {
  private parts: Float32Array[] = [];
  private baseSample = 0;
  private endSample = 0;

  get start(): number {
    return this.baseSample;
  }

  get end(): number {
    return this.endSample;
  }

  get length(): number {
    return this.endSample - this.baseSample;
  }

  append(samples: Float32Array): void {
    if (samples.length === 0) {
      return;
    }
    this.parts.push(samples);
    this.endSample += samples.length;
  }

  slice(startSample: number, endSample: number): Float32Array {
    const clampedStart = Math.max(this.baseSample, Math.floor(startSample));
    const clampedEnd = Math.min(this.endSample, Math.floor(endSample));
    if (clampedEnd <= clampedStart) {
      return new Float32Array(0);
    }
    const need = clampedEnd - clampedStart;
    const out = new Float32Array(need);
    let partCursor = this.baseSample;
    let outOffset = 0;

    for (let i = 0; i < this.parts.length && outOffset < need; i += 1) {
      const part = this.parts[i];
      if (!part) continue;
      const partStart = partCursor;
      const partEnd = partStart + part.length;
      partCursor = partEnd;
      if (partEnd <= clampedStart) {
        continue;
      }
      if (partStart >= clampedEnd) {
        break;
      }
      const copyStart = Math.max(clampedStart, partStart) - partStart;
      const copyEnd = Math.min(clampedEnd, partEnd) - partStart;
      out.set(part.subarray(copyStart, copyEnd), outOffset);
      outOffset += copyEnd - copyStart;
    }
    return out;
  }

  dropBefore(newBaseSample: number): void {
    const target = Math.min(this.endSample, Math.max(this.baseSample, Math.floor(newBaseSample)));
    let toDrop = target - this.baseSample;
    if (toDrop <= 0) {
      return;
    }
    let dropParts = 0;
    while (dropParts < this.parts.length && toDrop > 0) {
      const head = this.parts[dropParts];
      if (!head) {
        dropParts += 1;
        continue;
      }
      if (toDrop >= head.length) {
        toDrop -= head.length;
        dropParts += 1;
      } else {
        this.parts[dropParts] = head.subarray(toDrop);
        toDrop = 0;
      }
    }
    if (dropParts > 0) {
      this.parts.splice(0, dropParts);
    }
    this.baseSample = target;
  }
}

function isAsyncIterable(value: Iterable<unknown> | AsyncIterable<unknown>): value is AsyncIterable<unknown> {
  return Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === "function";
}

function toAsyncIterator(segments: Iterable<unknown> | AsyncIterable<unknown>): AsyncIterator<unknown> {
  if (isAsyncIterable(segments)) {
    return segments[Symbol.asyncIterator]();
  }
  const syncIter = segments[Symbol.iterator]();
  return {
    async next() {
      return syncIter.next();
    },
    async return() {
      syncIter.return?.();
      return { value: undefined, done: true };
    }
  };
}

class AsrAudioStream {
  readonly buffer = new SlidingPcmBuffer();
  peak = 0;
  skippedSegments = 0;
  emittedChunks = 0;
  private readonly iterator: AsyncIterator<unknown>;
  private readonly options: StreamAsrAudioChunksBaseOptions;
  private readonly skipWavEncode: boolean;
  private exhausted = false;
  private segmentIndex = 0;

  constructor(segments: Iterable<unknown> | AsyncIterable<unknown>, options: StreamAsrAudioChunksBaseOptions) {
    this.iterator = toAsyncIterator(segments);
    this.options = options;
    this.skipWavEncode =
      !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
      Boolean(options.skipWavEncode);
  }

  async pull(): Promise<boolean> {
    while (!this.exhausted) {
      let next: IteratorResult<unknown>;
      try {
        next = await this.iterator.next();
      } catch (error) {
        this.exhausted = true;
        throw error;
      }
      if (next.done) {
        this.exhausted = true;
        return false;
      }
      const mono = await this.decode(next.value);
      if (!mono || mono.length === 0) {
        continue;
      }
      for (let i = 0; i < mono.length; i += 1) {
        const abs = Math.abs(mono[i] ?? 0);
        if (abs > this.peak) {
          this.peak = abs;
        }
      }
      this.buffer.append(mono);
      return true;
    }
    return false;
  }

  async emit(pcm: Float32Array, spec: Omit<ChunkSpec, "index">): Promise<WavChunk> {
    const index = this.emittedChunks;
    this.emittedChunks += 1;
    const chunk: WavChunk = this.skipWavEncode
      ? {
          index,
          ...spec,
          wavBlob: new Blob([], { type: "audio/wav" }),
          pcm16k: pcm.byteOffset === 0 && pcm.byteLength === pcm.buffer.byteLength ? pcm : pcm.slice()
        }
      : { index, ...spec, wavBlob: encodeWav(pcm, SAMPLE_RATE) };
    if ((await this.options.onChunk(chunk)) === false) {
      throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
    }
    return chunk;
  }

  async close(): Promise<void> {
    if (this.exhausted) {
      return;
    }
    this.exhausted = true;
    try {
      await this.iterator.return?.();
    } catch {
    }
  }

  private async decode(segment: unknown): Promise<Float32Array | null> {
    const { decodeSegment, isAbortError } = this.options;
    const decodeRetries = this.options.decodeRetries ?? 0;
    const segmentIndex = this.segmentIndex;
    this.segmentIndex += 1;
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= decodeRetries; attempt += 1) {
      try {
        return await decodeSegment(segment);
      } catch (error) {
        if (typeof isAbortError === "function" && isAbortError(error)) {
          throw error;
        }
        lastError = error;
      }
    }
    if (!this.options.skipFailedSegments) {
      throw lastError;
    }
    this.skippedSegments += 1;
    logWarn("[BILISCRIPT] asr segment decode failed, skipping", {
      segmentIndex,
      attempts: decodeRetries + 1,
      error: getErrorMessage(lastError)
    });
    return null;
  }
}

async function runSoftCutStage(
  stream: AsrAudioStream,
  plan: AudioChunkPlan,
  onFirstChunkProbe: ((firstChunk: WavChunk) => Promise<boolean>) | null
): Promise<number | null> {
  const { buffer } = stream;
  const splitEnabled = plan.chunkSeconds > 0;
  const firstTargetSamples = Math.round(plan.firstChunkSeconds * SAMPLE_RATE);
  const regularTargetSamples = Math.round(plan.chunkSeconds * SAMPLE_RATE);
  let pendingOverlapSamples = 0;

  while (true) {
    while (splitEnabled) {
      const targetSamples = stream.emittedChunks === 0 ? firstTargetSamples : regularTargetSamples;
      if (!(buffer.length > targetSamples)) {
        break;
      }
      const chunkStart = buffer.start;
      const windowBuf = buffer.slice(chunkStart, chunkStart + targetSamples);
      const { cutSamples, nextOverlapSamples } = decideAudioChunkCut(windowBuf);
      const part = cutSamples === windowBuf.length ? windowBuf : windowBuf.subarray(0, cutSamples);
      buffer.dropBefore(chunkStart + Math.max(1, cutSamples - nextOverlapSamples));
      const chunk = await stream.emit(part, {
        startSec: chunkStart / SAMPLE_RATE,
        durationSec: cutSamples / SAMPLE_RATE,
        overlapLeadSec: pendingOverlapSamples / SAMPLE_RATE
      });
      pendingOverlapSamples = nextOverlapSamples;
      if (onFirstChunkProbe && chunk.index === 0 && (await onFirstChunkProbe(chunk))) {
        return chunkStart + cutSamples;
      }
    }
    if (!(await stream.pull())) {
      break;
    }
  }

  const tailSamples = buffer.length;
  if (tailSamples > 0 && (stream.emittedChunks === 0 || tailSamples > pendingOverlapSamples)) {
    await stream.emit(buffer.slice(buffer.start, buffer.end), {
      startSec: buffer.start / SAMPLE_RATE,
      durationSec: tailSamples / SAMPLE_RATE,
      overlapLeadSec: pendingOverlapSamples / SAMPLE_RATE
    });
  }
  return null;
}

async function runVadStage(
  stream: AsrAudioStream,
  createScorer: VadScorerFactory | undefined,
  startSample: number
): Promise<VadFrameScorer["kind"]> {
  const { buffer } = stream;
  const scorer = createScorer ? await createScorer() : createEnergyVadScorer();
  const segmenter = createStreamingVadSegmenter(
    { sampleRate: SAMPLE_RATE, frameSamples: VAD_FRAME_SAMPLES },
    startSample
  );
  buffer.dropBefore(startSample);
  let scoredUpToSample = startSample;

  const emitSegments = async (segments: VadSpeechSegment[]): Promise<void> => {
    for (const seg of segments) {
      const pcm = buffer.slice(seg.startSample, seg.endSample);
      if (pcm.length === 0) {
        continue;
      }
      await stream.emit(pcm, { startSec: seg.startSec, durationSec: seg.durationSec, overlapLeadSec: 0 });
    }
  };

  try {
    do {
      while (buffer.end - scoredUpToSample >= VAD_FRAME_SAMPLES) {
        const frame = buffer.slice(scoredUpToSample, scoredUpToSample + VAD_FRAME_SAMPLES);
        scoredUpToSample += VAD_FRAME_SAMPLES;
        await emitSegments(segmenter.pushFrame(await scorer.scoreFrame(frame)));
        buffer.dropBefore(Math.min(segmenter.getRetainedStartSample(), scoredUpToSample));
      }
    } while (await stream.pull());

    if (buffer.end > scoredUpToSample) {
      const tailSlice = buffer.slice(scoredUpToSample, buffer.end);
      let tailFrame = tailSlice;
      if (scorer.kind !== "energy") {
        tailFrame = new Float32Array(VAD_FRAME_SAMPLES);
        tailFrame.set(tailSlice, 0);
      }
      scoredUpToSample = buffer.end;
      await emitSegments(segmenter.pushFrame(await scorer.scoreFrame(tailFrame)));
    }
    await emitSegments(segmenter.flush(buffer.end));
  } finally {
    await scorer.dispose();
  }
  return scorer.kind;
}

export async function streamAsrAudioChunks(
  segments: Iterable<unknown> | AsyncIterable<unknown>,
  options: StreamAsrAudioChunksOptions
): Promise<StreamAsrAudioChunksResult> {
  const stream = new AsrAudioStream(segments, options);
  let vadBackend: VadFrameScorer["kind"] | null = null;
  try {
    if (options.mode === "vad") {
      vadBackend = await runVadStage(stream, options.createScorer, 0);
    } else {
      const plan = resolveChunkPlan(options.plan);
      const onFirstChunkProbe =
        options.mode === "adaptive-vad" && plan.chunkSeconds > 0 ? options.onFirstChunkProbe : null;
      const vadStartSample = await runSoftCutStage(stream, plan, onFirstChunkProbe);
      if (vadStartSample !== null && options.mode === "adaptive-vad") {
        vadBackend = await runVadStage(stream, options.createScorer, vadStartSample);
      } else if (!onFirstChunkProbe) {
        const durationSec = stream.buffer.end / SAMPLE_RATE;
        if (stream.peak < SILENT_PEAK_THRESHOLD && durationSec > 0) {
          throw new Error(`音频解码失败：解码结果疑似静音（时长 ${durationSec}s、峰值幅度 ${stream.peak}）`);
        }
      }
    }
  } finally {
    await stream.close();
  }
  return {
    totalChunks: stream.emittedChunks,
    totalDurationSec: stream.buffer.end / SAMPLE_RATE,
    skippedSegments: stream.skippedSegments,
    vadBackend
  };
}
