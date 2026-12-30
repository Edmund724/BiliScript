import { encodeWav, resolveChunkPlan, type AudioChunkPlan, type AudioChunkPlanInput, type ChunkSpec } from "./chunker.js";
import { computeCenteredFrameRms, createEnergyVadScorer, type VadFrameScorer } from "./energy-vad.js";
import type { TranscribeChunk } from "./engine.js";
import {
  VAD_FRAME_SAMPLES,
  VAD_HARD_MAX_SEC,
  VAD_SAMPLE_RATE,
  VAD_TARGET_MAX_SEC,
  createStreamingVadSegmenter,
  findLowestProbabilityValleyFrame,
  type VadSpeechSegment
} from "./vad-segmenter.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { ASR_PENDING_CHUNKS_LIMIT_MESSAGE, type AsrRetryChunk, type TranscriptionResult } from "./protocol.js";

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

export interface WavChunk extends ChunkSpec, Pick<TranscribeChunk, "speechRanges"> {
  wavBlob: Blob;
  pcm16k?: Float32Array;
}

interface StreamAsrAudioChunksBaseOptions {
  readonly decodeSegment: (segment: unknown) => Promise<Float32Array>;
  readonly onChunk: (chunk: WavChunk) => boolean | void | Promise<boolean | void>;
  readonly vadScheduler?: typeof timerVadScheduler;
  readonly skipWavEncode?: boolean;
  readonly encodeWav?: (
    pcm: Float32Array,
    sampleRate: number
  ) => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>;
  readonly decodeRetries?: number;
  readonly skipFailedSegments?: boolean;
  readonly isAbortError?: (error: unknown) => boolean;
}

type VadScorerFactory = () => Promise<VadFrameScorer> | VadFrameScorer;

export type StreamAsrAudioChunksOptions = StreamAsrAudioChunksBaseOptions &
  (
    | { readonly mode: "fixed"; readonly plan: AudioChunkPlanInput; readonly allowSilentWindow?: boolean }
    | { readonly mode: "retry"; readonly chunks: readonly AsrRetryChunk[] }
    | { readonly mode: "vad"; readonly createScorer?: VadScorerFactory; readonly mergeShortChunks?: boolean }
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
const MERGE_GAP_SAMPLES = 0.8 * SAMPLE_RATE;
const SOFT_CUT_LOOKBACK_SEC = 8;
const SOFT_CUT_WINDOW_SEC = 0.28;
const SOFT_CUT_STEP_SEC = 0.02;
const SILENCE_RMS_THRESHOLD = 0.008;
const SILENCE_MEDIAN_RATIO = 0.15;
const FALLBACK_OVERLAP_SEC = 1.5;
const SILENT_PEAK_THRESHOLD = 0.001;
const VAD_GAP_ACTIVE_RMS_THRESHOLD = 0.02;
const VAD_GAP_MIN_ACTIVE_START_SEC = 0.25;
const VAD_GAP_SILENCE_RESET_SEC = 2.0;
const VAD_GAP_PAD_SEC = 0.12;
const VAD_GAP_MIN_EMIT_SEC = 8.0;
const VAD_GAP_CONTINUATION_TAIL_MIN_SEC = 1.5;
const VAD_GAP_CHUNK_SEARCH_START_SEC = 14.0;
const VAD_GAP_CHUNK_MAX_SEC = 20.0;
const timerVadScheduler = {
  frameInterval: 64,
  minElapsedMs: 10,
  yieldToEventLoop: () => new Promise<void>(resolve => setTimeout(resolve, 0))
};

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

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
    const out = new Float32Array(clampedEnd - clampedStart);
    this.copyRangeInto(clampedStart, clampedEnd, out);
    return out;
  }

  copyInto(startSample: number, target: Float32Array): number {
    const clampedStart = Math.max(this.baseSample, Math.floor(startSample));
    const clampedEnd = Math.min(this.endSample, clampedStart + target.length);
    if (clampedEnd <= clampedStart) {
      return 0;
    }
    return this.copyRangeInto(clampedStart, clampedEnd, target);
  }

  private copyRangeInto(clampedStart: number, clampedEnd: number, out: Float32Array): number {
    const need = clampedEnd - clampedStart;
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
    return outOffset;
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

function readDeclaredPeak(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || !("peak" in value)) {
    return undefined;
  }
  const peak = Number(value.peak);
  return Number.isFinite(peak) ? Math.max(0, peak) : undefined;
}

class AsrAudioStream {
  readonly buffer = new SlidingPcmBuffer();
  readonly vadScheduler: typeof timerVadScheduler;
  peak = 0;
  skippedSegments = 0;
  emittedChunks = 0;
  private readonly iterator: AsyncIterator<unknown>;
  private readonly options: StreamAsrAudioChunksOptions;
  private readonly skipWavEncode: boolean;
  private exhausted = false;
  private segmentIndex = 0;

  constructor(segments: Iterable<unknown> | AsyncIterable<unknown>, options: StreamAsrAudioChunksOptions) {
    this.iterator = toAsyncIterator(segments);
    this.options = options;
    this.vadScheduler = options.vadScheduler ?? timerVadScheduler;
    this.skipWavEncode = Boolean(options.skipWavEncode);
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
      const item = next.value;
      const mono = await this.decode(item);
      if (!mono || mono.length === 0) {
        continue;
      }
      const declaredPeak = readDeclaredPeak(item);
      if (declaredPeak !== undefined) {
        if (declaredPeak > this.peak) {
          this.peak = declaredPeak;
        }
      } else {
        for (let i = 0; i < mono.length; i += 1) {
          const abs = Math.abs(mono[i] ?? 0);
          if (abs > this.peak) {
            this.peak = abs;
          }
        }
      }
      this.buffer.append(mono);
      return true;
    }
    return false;
  }

  async emit(
    pcm: Float32Array,
    spec: Omit<WavChunk, "index" | "wavBlob" | "pcm16k"> & { index?: number }
  ): Promise<WavChunk> {
    const index = spec.index ?? this.emittedChunks;
    this.emittedChunks += 1;
    const wavBlob = this.skipWavEncode
      ? new Blob([], { type: "audio/wav" })
      : this.options.encodeWav
        ? new Blob([await this.options.encodeWav(pcm, SAMPLE_RATE)], { type: "audio/wav" })
        : encodeWav(pcm, SAMPLE_RATE);
    const chunk: WavChunk = this.skipWavEncode
      ? {
          ...spec,
          index,
          wavBlob,
          pcm16k: pcm.byteOffset === 0 && pcm.byteLength === pcm.buffer.byteLength ? pcm : pcm.slice()
        }
      : { ...spec, index, wavBlob };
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
    if (this.options.mode === "retry" || !this.options.skipFailedSegments) {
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

async function runRetryStage(stream: AsrAudioStream, chunks: readonly AsrRetryChunk[]): Promise<void> {
  const { buffer } = stream;
  for (const chunk of chunks) {
    const start = Math.round(chunk.startSec * SAMPLE_RATE);
    const end = start + Math.round(chunk.durationSec * SAMPLE_RATE);
    while (buffer.end < end) {
      buffer.dropBefore(start);
      if (!(await stream.pull())) {
        throw new Error("音频长度不足，无法重试原片段，请重新抓取字幕。");
      }
    }
    await stream.emit(buffer.slice(start, end), { ...chunk, overlapLeadSec: chunk.overlapLeadSec ?? 0 });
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

interface GapFallbackSegment {
  readonly startSample: number;
  readonly endSample: number;
  readonly startSec: number;
  readonly durationSec: number;
}

interface HighEnergyGapFallback {
  recordFrameRms(rms: number): void;
  advanceTo(targetFrame: number, maxSample?: number): GapFallbackSegment[];
  flushBefore(limitFrame: number, maxSample?: number): GapFallbackSegment[];
  markCoveredUpTo(frame: number): void;
  flushAll(totalFrames: number, maxSample?: number): GapFallbackSegment[];
  getRetainedStartSample(): number;
}

function createHighEnergyGapFallback(startSample: number, mergeShortChunks: boolean): HighEnergyGapFallback {
  const frameSec = VAD_FRAME_SAMPLES / SAMPLE_RATE;
  const toFrames = (sec: number): number => Math.max(1, Math.round(sec / frameSec));
  const minActiveStartFrames = toFrames(VAD_GAP_MIN_ACTIVE_START_SEC);
  const silenceResetFrames = toFrames(VAD_GAP_SILENCE_RESET_SEC);
  const padFrames = toFrames(VAD_GAP_PAD_SEC);
  const minEmitFrames = toFrames(VAD_GAP_MIN_EMIT_SEC);
  const continuationTailMinFrames = toFrames(VAD_GAP_CONTINUATION_TAIL_MIN_SEC);
  const searchStartFrames = toFrames(mergeShortChunks ? VAD_TARGET_MAX_SEC : VAD_GAP_CHUNK_SEARCH_START_SEC);
  const maxChunkFrames = Math.floor((mergeShortChunks ? VAD_HARD_MAX_SEC : VAD_GAP_CHUNK_MAX_SEC) / frameSec);

  const rmsRing: number[] = [];
  let rmsBaseFrame = 0;
  let totalRecordedFrames = 0;
  let cursorFrame = 0;
  let coveredUpToFrame = 0;

  let activeCandidateStartFrame = -1;
  let activeCandidateCount = 0;
  let inRun = false;
  let runStartFrame = -1;
  let silenceStartFrame = -1;
  let emittedInRun = false;

  function readRms(frameIndex: number): number {
    const idx = frameIndex - rmsBaseFrame;
    if (idx < 0 || idx >= rmsRing.length) {
      return Number.POSITIVE_INFINITY;
    }
    return rmsRing[idx] ?? Number.POSITIVE_INFINITY;
  }

  function makeGapSegment(sFrame: number, eFrame: number, maxSample?: number): GapFallbackSegment | null {
    const segStart = Math.max(0, startSample + sFrame * VAD_FRAME_SAMPLES);
    const rawEnd = Math.max(segStart, startSample + eFrame * VAD_FRAME_SAMPLES);
    const segEnd =
      typeof maxSample === "number" && Number.isFinite(maxSample)
        ? Math.max(segStart, Math.min(rawEnd, maxSample))
        : rawEnd;
    if (segEnd <= segStart) {
      return null;
    }
    return {
      startSample: segStart,
      endSample: segEnd,
      startSec: segStart / SAMPLE_RATE,
      durationSec: (segEnd - segStart) / SAMPLE_RATE
    };
  }

  function resetRunState(): void {
    activeCandidateStartFrame = -1;
    activeCandidateCount = 0;
    inRun = false;
    runStartFrame = -1;
    silenceStartFrame = -1;
    emittedInRun = false;
  }

  function emitSpan(spanStart: number, spanEnd: number, out: GapFallbackSegment[], maxSample?: number): void {
    let cur = Math.max(coveredUpToFrame, spanStart);
    const end = spanEnd;
    if (end <= cur) {
      return;
    }
    while (end - cur > maxChunkFrames) {
      const cut = findLowestProbabilityValleyFrame(
        readRms,
        cur + searchStartFrames,
        cur + maxChunkFrames
      );
      const safeCut = Math.max(cur + 1, Math.min(end - 1, cut));
      const seg = makeGapSegment(cur, safeCut, maxSample);
      if (seg) {
        out.push(seg);
      }
      coveredUpToFrame = safeCut;
      cur = safeCut;
    }
    if (end > cur) {
      const seg = makeGapSegment(cur, end, maxSample);
      if (seg) {
        out.push(seg);
      }
      coveredUpToFrame = end;
    }
  }

  function getRetainedStartFrame(): number {
    let minFrame = Math.max(coveredUpToFrame, cursorFrame - padFrames);
    if (inRun && runStartFrame >= 0 && runStartFrame < minFrame) {
      minFrame = runStartFrame;
    }
    if (activeCandidateStartFrame >= 0) {
      const paddedCandidate = Math.max(coveredUpToFrame, activeCandidateStartFrame - padFrames);
      if (paddedCandidate < minFrame) {
        minFrame = paddedCandidate;
      }
    }
    return Math.max(coveredUpToFrame, minFrame);
  }

  function trimRmsRing(): void {
    const retainFrom = getRetainedStartFrame();
    const drop = retainFrom - rmsBaseFrame;
    if (drop > 256) {
      rmsRing.splice(0, drop);
      rmsBaseFrame += drop;
    }
  }

  function stepFrame(frameIndex: number, out: GapFallbackSegment[], maxSample?: number): void {
    const rms = readRms(frameIndex);
    const isActive = Number.isFinite(rms) && rms >= VAD_GAP_ACTIVE_RMS_THRESHOLD;

    if (!inRun) {
      if (isActive) {
        if (activeCandidateStartFrame < 0) {
          activeCandidateStartFrame = frameIndex;
          activeCandidateCount = 1;
        } else {
          activeCandidateCount += 1;
        }
        if (activeCandidateCount >= minActiveStartFrames) {
          inRun = true;
          runStartFrame = Math.max(coveredUpToFrame, activeCandidateStartFrame - padFrames);
          silenceStartFrame = -1;
          emittedInRun = false;
          activeCandidateStartFrame = -1;
          activeCandidateCount = 0;
        }
      } else {
        activeCandidateStartFrame = -1;
        activeCandidateCount = 0;
      }
      return;
    }

    if (isActive) {
      silenceStartFrame = -1;
    } else {
      if (silenceStartFrame < 0) {
        silenceStartFrame = frameIndex;
      }
      if (frameIndex + 1 - silenceStartFrame >= silenceResetFrames) {
        const rawEnd = silenceStartFrame;
        const rawLen = rawEnd - runStartFrame;
        const threshold = emittedInRun ? continuationTailMinFrames : minEmitFrames;
        if (rawLen >= threshold) {
          const paddedEnd = Math.min(frameIndex + 1, rawEnd + padFrames);
          emitSpan(runStartFrame, paddedEnd, out, maxSample);
        }
        resetRunState();
        return;
      }
    }

    const spanEndNow = frameIndex + 1;
    if (spanEndNow - runStartFrame >= maxChunkFrames) {
      const cut = findLowestProbabilityValleyFrame(
        readRms,
        runStartFrame + searchStartFrames,
        Math.min(spanEndNow, runStartFrame + maxChunkFrames)
      );
      const safeCut = Math.max(runStartFrame + 1, Math.min(spanEndNow, cut));
      const seg = makeGapSegment(runStartFrame, safeCut, maxSample);
      if (seg) {
        out.push(seg);
      }
      coveredUpToFrame = safeCut;
      runStartFrame = safeCut;
      emittedInRun = true;
      if (silenceStartFrame >= 0 && silenceStartFrame < safeCut) {
        silenceStartFrame = safeCut;
      }
    }
  }

  function advanceTo(targetFrame: number, maxSample?: number): GapFallbackSegment[] {
    const clampedTarget = Math.min(totalRecordedFrames, Math.max(cursorFrame, Math.floor(targetFrame)));
    const out: GapFallbackSegment[] = [];
    while (cursorFrame < clampedTarget) {
      stepFrame(cursorFrame, out, maxSample);
      cursorFrame += 1;
    }
    trimRmsRing();
    return out;
  }

  function flushBefore(limitFrame: number, maxSample?: number): GapFallbackSegment[] {
    const limit = Math.max(coveredUpToFrame, Math.min(totalRecordedFrames, Math.floor(limitFrame)));
    const out = advanceTo(limit, maxSample);
    if (inRun && runStartFrame >= 0) {
      const rawEnd = silenceStartFrame >= 0 ? Math.min(silenceStartFrame, limit) : limit;
      const rawLen = rawEnd - runStartFrame;
      const threshold = emittedInRun ? continuationTailMinFrames : minEmitFrames;
      if (rawLen >= threshold) {
        const paddedEnd = Math.min(limit, rawEnd + padFrames);
        emitSpan(runStartFrame, paddedEnd, out, maxSample);
      }
    }
    resetRunState();
    trimRmsRing();
    return out;
  }

  return {
    recordFrameRms(rms: number): void {
      rmsRing.push(Number.isFinite(rms) ? rms : 0);
      totalRecordedFrames += 1;
    },

    advanceTo,

    flushBefore,

    markCoveredUpTo(frame: number): void {
      const next = Math.max(coveredUpToFrame, Math.floor(frame));
      coveredUpToFrame = next;
      if (cursorFrame < next) {
        cursorFrame = next;
      }
      resetRunState();
      trimRmsRing();
    },

    flushAll(totalFrames: number, maxSample?: number): GapFallbackSegment[] {
      const limit = Math.max(cursorFrame, Math.min(totalRecordedFrames, Math.floor(totalFrames)));
      const out = flushBefore(limit, maxSample);
      rmsRing.length = 0;
      rmsBaseFrame = totalRecordedFrames;
      return out;
    },

    getRetainedStartSample(): number {
      return startSample + getRetainedStartFrame() * VAD_FRAME_SAMPLES;
    }
  };
}

async function runVadStage(
  stream: AsrAudioStream,
  createScorer: VadScorerFactory | undefined,
  startSample: number,
  mergeShortChunks: boolean
): Promise<VadFrameScorer["kind"]> {
  const { buffer, vadScheduler } = stream;
  const scorer = createScorer ? await createScorer() : createEnergyVadScorer();
  const segmenter = createStreamingVadSegmenter(
    { sampleRate: SAMPLE_RATE, frameSamples: VAD_FRAME_SAMPLES },
    startSample
  );
  const gapFallback = scorer.kind !== "energy" ? createHighEnergyGapFallback(startSample, mergeShortChunks) : null;
  buffer.dropBefore(startSample);
  let scoredUpToSample = startSample;
  let totalFrames = 0;

  let pending: GapFallbackSegment[] = [];
  const flushPending = async (): Promise<void> => {
    const first = pending[0];
    const last = pending.at(-1);
    if (!first || !last) return;
    const pcm = buffer.slice(first.startSample, last.endSample);
    const ranges = pending;
    pending = [];
    if (pcm.length > 0) {
      await stream.emit(pcm, {
        startSec: first.startSec,
        durationSec: ranges.length === 1 ? first.durationSec : pcm.length / SAMPLE_RATE,
        overlapLeadSec: 0,
        ...(ranges.length > 1 ? { speechRanges: ranges } : {})
      });
    }
  };

  const queueSegment = async (seg: GapFallbackSegment): Promise<void> => {
    const first = pending[0];
    const last = pending.at(-1);
    if (
      first && last &&
      (seg.startSample - last.endSample > MERGE_GAP_SAMPLES ||
        seg.endSample - first.startSample > VAD_HARD_MAX_SEC * SAMPLE_RATE)
    ) {
      await flushPending();
    }
    const start = pending[0]?.startSample ?? seg.startSample;
    pending.push(seg);
    if (!mergeShortChunks || stream.emittedChunks === 0 || seg.endSample - start >= VAD_TARGET_MAX_SEC * SAMPLE_RATE) {
      await flushPending();
    }
  };

  const emitGapSegments = async (segments: GapFallbackSegment[]): Promise<void> => {
    for (const seg of segments) await queueSegment(seg);
  };

  const emitSegments = async (segments: VadSpeechSegment[], maxSample?: number): Promise<void> => {
    for (const seg of segments) {
      if (gapFallback) {
        await emitGapSegments(gapFallback.flushBefore(seg.startFrame, maxSample));
      }
      await queueSegment(seg);
      gapFallback?.markCoveredUpTo(seg.endFrame);
    }
  };

  const advanceVadBuffer = async (): Promise<void> => {
    const segRetained = segmenter.getRetainedStartSample();
    if (gapFallback) {
      const safeFrame = Math.max(0, Math.floor((segRetained - startSample) / VAD_FRAME_SAMPLES));
      await emitGapSegments(gapFallback.advanceTo(safeFrame));
    }
    const retained = Math.min(segRetained, gapFallback?.getRetainedStartSample() ?? segRetained, scoredUpToSample);
    const last = pending.at(-1);
    if (last && retained - last.endSample > MERGE_GAP_SAMPLES) await flushPending();
    buffer.dropBefore(Math.min(pending[0]?.startSample ?? retained, retained));
  };

  const frameBuf = new Float32Array(VAD_FRAME_SAMPLES);
  let framesSinceYield = 0;
  let lastYieldAt = nowMs();

  try {
    do {
      while (buffer.end - scoredUpToSample >= VAD_FRAME_SAMPLES) {
        buffer.copyInto(scoredUpToSample, frameBuf);
        scoredUpToSample += VAD_FRAME_SAMPLES;
        totalFrames += 1;
        gapFallback?.recordFrameRms(computeCenteredFrameRms(frameBuf));
        await emitSegments(segmenter.pushFrame(await scorer.scoreFrame(frameBuf)));
        await advanceVadBuffer();
        framesSinceYield += 1;
        if (framesSinceYield >= vadScheduler.frameInterval) {
          framesSinceYield = 0;
          const now = nowMs();
          if (now - lastYieldAt >= vadScheduler.minElapsedMs) {
            await vadScheduler.yieldToEventLoop();
            lastYieldAt = nowMs();
          }
        }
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
      totalFrames += 1;
      gapFallback?.recordFrameRms(computeCenteredFrameRms(tailSlice));
      await emitSegments(segmenter.pushFrame(await scorer.scoreFrame(tailFrame)), buffer.end);
      await advanceVadBuffer();
    }
    await emitSegments(segmenter.flush(buffer.end), buffer.end);
    if (gapFallback) {
      await emitGapSegments(gapFallback.flushAll(totalFrames, buffer.end));
    }
    await flushPending();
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
    if (options.mode === "retry") {
      await runRetryStage(stream, options.chunks);
    } else if (options.mode === "vad") {
      vadBackend = await runVadStage(stream, options.createScorer, 0, options.mergeShortChunks === true);
    } else {
      const plan = resolveChunkPlan(options.plan);
      const onFirstChunkProbe =
        options.mode === "adaptive-vad" && plan.chunkSeconds > 0 ? options.onFirstChunkProbe : null;
      const vadStartSample = await runSoftCutStage(stream, plan, onFirstChunkProbe);
      if (vadStartSample !== null && options.mode === "adaptive-vad") {
        vadBackend = await runVadStage(stream, options.createScorer, vadStartSample, false);
      } else if (!onFirstChunkProbe) {
        const durationSec = stream.buffer.end / SAMPLE_RATE;
        if (stream.peak < SILENT_PEAK_THRESHOLD && durationSec > 0 && !(options.mode === "fixed" && options.allowSilentWindow)) {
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
