import { decideAudioChunkCut, encodeWav, resolveChunkPlan, type WavChunk } from "./chunker.js";
import { createEnergyVadScorer, type EnergyVadOptions, type VadFrameScorer } from "./energy-vad.js";
import {
  VAD_FRAME_SAMPLES,
  VAD_SAMPLE_RATE,
  createStreamingVadSegmenter,
  type VadSegmenterOptions,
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

export interface VadPcmChunk extends WavChunk {
  readonly endSec: number;
}

export interface StreamVadWavChunksOptions {
  readonly sampleRate?: number;
  readonly vadOptions?: VadSegmenterOptions;
  readonly energyOptions?: EnergyVadOptions;
  readonly createScorer?: () => Promise<VadFrameScorer> | VadFrameScorer;
  readonly initialOffsetSamples?: number;
  readonly initialChunkIndex?: number;
  readonly preloadedPcm?: readonly Float32Array[];
  readonly skipWavEncode?: boolean;
  readonly decodeSegment: (segment: unknown) => Promise<Float32Array>;
  readonly onChunk: (chunk: VadPcmChunk) => boolean | void | Promise<boolean | void>;
  readonly decodeRetries?: number;
  readonly skipFailedSegments?: boolean;
  readonly isAbortError?: (error: unknown) => boolean;
}

export interface StreamVadWavChunksResult {
  readonly totalChunks: number;
  readonly totalDurationSec: number;
  readonly speechDurationSec: number;
  readonly peak: number;
  readonly skippedSegments: number;
  readonly vadBackend: "silero" | "energy";
}

class SlidingPcmBuffer {
  private parts: Float32Array[] = [];
  private baseSample: number;
  private endSample: number;

  constructor(initialBaseSample = 0) {
    this.baseSample = Math.max(0, Math.floor(initialBaseSample));
    this.endSample = this.baseSample;
  }

  get start(): number {
    return this.baseSample;
  }

  get end(): number {
    return this.endSample;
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

export async function slicePcmWithVad(
  pcm16k: Float32Array,
  options: {
    readonly sampleRate?: number;
    readonly vadOptions?: VadSegmenterOptions;
    readonly energyOptions?: EnergyVadOptions;
    readonly scorer?: VadFrameScorer;
    readonly initialOffsetSamples?: number;
    readonly initialChunkIndex?: number;
    readonly skipWavEncode?: boolean;
  } = {}
): Promise<{ segments: VadSpeechSegment[]; chunks: VadPcmChunk[]; vadBackend: "silero" | "energy" }> {
  const sampleRate = options.sampleRate ?? VAD_SAMPLE_RATE;
  const frameSamples = options.vadOptions?.frameSamples ?? VAD_FRAME_SAMPLES;
  const initialOffsetSamples = Math.max(0, Math.floor(options.initialOffsetSamples ?? 0));
  const ownedScorer = !options.scorer;
  const scorer = options.scorer ?? createEnergyVadScorer(options.energyOptions);
  const segmenter = createStreamingVadSegmenter(
    { ...options.vadOptions, sampleRate, frameSamples },
    initialOffsetSamples
  );

  const segments: VadSpeechSegment[] = [];
  const padded = new Float32Array(frameSamples);
  try {
    const totalFrames = Math.ceil(pcm16k.length / frameSamples);
    for (let i = 0; i < totalFrames; i += 1) {
      const start = i * frameSamples;
      const end = Math.min(start + frameSamples, pcm16k.length);
      const slice = pcm16k.subarray(start, end);
      let frame: Float32Array;
      if (slice.length === frameSamples || scorer.kind === "energy") {
        frame = slice;
      } else {
        padded.fill(0);
        padded.set(slice, 0);
        frame = padded;
      }
      const prob = await scorer.scoreFrame(frame);
      const ready = segmenter.pushFrame(prob);
      for (const seg of ready) {
        segments.push(seg);
      }
    }
    const tail = segmenter.flush(initialOffsetSamples + pcm16k.length);
    for (const seg of tail) {
      segments.push(seg);
    }
  } finally {
    if (ownedScorer) {
      await scorer.dispose();
    }
  }

  let nextIdx = Math.max(0, Math.floor(options.initialChunkIndex ?? 0));
  const chunks: VadPcmChunk[] = [];
  for (const seg of segments) {
    const localStart = Math.max(0, seg.startSample - initialOffsetSamples);
    const localEnd = Math.min(pcm16k.length, seg.endSample - initialOffsetSamples);
    if (localEnd <= localStart) {
      continue;
    }
    const slice = pcm16k.subarray(localStart, localEnd);
    const wavBlob = options.skipWavEncode
      ? new Blob([], { type: "audio/wav" })
      : encodeWav(slice, sampleRate);
    chunks.push({
      index: nextIdx,
      startSec: seg.startSec,
      endSec: seg.endSec,
      durationSec: seg.durationSec,
      overlapLeadSec: 0,
      wavBlob,
      ...(options.skipWavEncode ? { pcm16k: slice.slice() } : {})
    });
    nextIdx += 1;
  }

  return { segments, chunks, vadBackend: scorer.kind };
}

async function decodeSegmentWithRetry(params: {
  segment: unknown;
  segmentIndex: number;
  decodeSegment: (segment: unknown) => Promise<Float32Array>;
  decodeRetries: number;
  skipFailedSegments: boolean;
  isAbortError?: (error: unknown) => boolean;
  logLabel: string;
}): Promise<{ mono: Float32Array | null; skipped: boolean }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= params.decodeRetries; attempt += 1) {
    try {
      return { mono: await params.decodeSegment(params.segment), skipped: false };
    } catch (error) {
      if (typeof params.isAbortError === "function" && params.isAbortError(error)) {
        throw error;
      }
      lastError = error;
    }
  }
  if (!params.skipFailedSegments) {
    throw lastError;
  }
  logWarn(params.logLabel, {
    segmentIndex: params.segmentIndex,
    attempts: params.decodeRetries + 1,
    error: getErrorMessage(lastError)
  });
  return { mono: null, skipped: true };
}

export async function streamVadWavChunks(
  segments: Iterable<unknown> | AsyncIterable<unknown>,
  options: StreamVadWavChunksOptions
): Promise<StreamVadWavChunksResult> {
  const sampleRate = options.sampleRate ?? VAD_SAMPLE_RATE;
  const frameSamples = options.vadOptions?.frameSamples ?? VAD_FRAME_SAMPLES;
  const initialOffsetSamples = Math.max(0, Math.floor(options.initialOffsetSamples ?? 0));
  const decodeRetries = options.decodeRetries ?? 0;
  const skipFailedSegments = Boolean(options.skipFailedSegments);

  const scorer = options.createScorer
    ? await options.createScorer()
    : createEnergyVadScorer(options.energyOptions);
  const segmenter = createStreamingVadSegmenter(
    { ...options.vadOptions, sampleRate, frameSamples },
    initialOffsetSamples
  );

  const pcmBuffer = new SlidingPcmBuffer(initialOffsetSamples);
  let scoredUpToSample = initialOffsetSamples;
  let nextChunkIndex = Math.max(0, Math.floor(options.initialChunkIndex ?? 0));
  let emittedChunks = 0;
  let speechDurationSec = 0;
  let peak = 0;
  let skippedSegments = 0;
  const paddedFrame = new Float32Array(frameSamples);

  const emitReadySegments = async (ready: VadSpeechSegment[]): Promise<void> => {
    for (const seg of ready) {
      const pcm = pcmBuffer.slice(seg.startSample, seg.endSample);
      if (pcm.length === 0) {
        continue;
      }
      const chunk: VadPcmChunk = {
        index: nextChunkIndex,
        startSec: seg.startSec,
        endSec: seg.endSec,
        durationSec: seg.durationSec,
        overlapLeadSec: 0,
        wavBlob: options.skipWavEncode
          ? new Blob([], { type: "audio/wav" })
          : encodeWav(pcm, sampleRate),
        ...(options.skipWavEncode ? { pcm16k: pcm } : {})
      };
      nextChunkIndex += 1;
      emittedChunks += 1;
      speechDurationSec += seg.durationSec;
      const accepted = await options.onChunk(chunk);
      if (accepted === false) {
        throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
      }
    }
    const retainSample = segmenter.getRetainedStartSample();
    const safeDropBefore = Math.min(retainSample, scoredUpToSample);
    pcmBuffer.dropBefore(safeDropBefore);
  };

  const ingestMono = async (mono: Float32Array): Promise<void> => {
    if (mono.length === 0) {
      return;
    }
    for (let i = 0; i < mono.length; i += 1) {
      const abs = Math.abs(mono[i] ?? 0);
      if (abs > peak) {
        peak = abs;
      }
    }
    pcmBuffer.append(mono);
    while (pcmBuffer.end - scoredUpToSample >= frameSamples) {
      const frame = pcmBuffer.slice(scoredUpToSample, scoredUpToSample + frameSamples);
      scoredUpToSample += frameSamples;
      const prob = await scorer.scoreFrame(frame);
      const ready = segmenter.pushFrame(prob);
      if (ready.length > 0) {
        await emitReadySegments(ready);
      } else {
        const retainSample = segmenter.getRetainedStartSample();
        pcmBuffer.dropBefore(Math.min(retainSample, scoredUpToSample));
      }
    }
  };

  try {
    if (options.preloadedPcm) {
      for (const mono of options.preloadedPcm) {
        await ingestMono(mono);
      }
    }

    let segmentIndex = 0;
    for await (const segment of segments) {
      const decoded = await decodeSegmentWithRetry({
        segment,
        segmentIndex,
        decodeSegment: options.decodeSegment,
        decodeRetries,
        skipFailedSegments,
        ...(options.isAbortError ? { isAbortError: options.isAbortError } : {}),
        logLabel: "[BILISCRIPT] asr vad segment decode failed, skipping"
      });
      segmentIndex += 1;
      if (decoded.skipped) {
        skippedSegments += 1;
        continue;
      }
      if (!decoded.mono) {
        continue;
      }
      await ingestMono(decoded.mono);
    }

    const remainder = pcmBuffer.end - scoredUpToSample;
    if (remainder > 0) {
      const tailSlice = pcmBuffer.slice(scoredUpToSample, pcmBuffer.end);
      let tailFrame: Float32Array;
      if (scorer.kind === "energy") {
        tailFrame = tailSlice;
      } else {
        paddedFrame.fill(0);
        paddedFrame.set(tailSlice, 0);
        tailFrame = paddedFrame;
      }
      scoredUpToSample = pcmBuffer.end;
      const prob = await scorer.scoreFrame(tailFrame);
      const ready = segmenter.pushFrame(prob);
      if (ready.length > 0) {
        await emitReadySegments(ready);
      }
    }

    const flushed = segmenter.flush(pcmBuffer.end);
    if (flushed.length > 0) {
      await emitReadySegments(flushed);
    }
  } finally {
    await scorer.dispose();
  }

  return {
    totalChunks: emittedChunks,
    totalDurationSec: Math.max(0, (pcmBuffer.end - initialOffsetSamples) / sampleRate),
    speechDurationSec,
    peak,
    skippedSegments,
    vadBackend: scorer.kind
  };
}

export interface StreamAdaptiveCloudChunksOptions {
  readonly chunkSeconds: number;
  readonly firstChunkSeconds?: number;
  readonly sampleRate?: number;
  readonly vadOptions?: VadSegmenterOptions;
  readonly energyOptions?: EnergyVadOptions;
  readonly createScorer?: () => Promise<VadFrameScorer> | VadFrameScorer;
  readonly decodeSegment: (segment: unknown) => Promise<Float32Array>;
  readonly onChunk: (chunk: WavChunk) => boolean | void | Promise<boolean | void>;
  readonly onFirstChunkProbe: (firstChunk: WavChunk) => Promise<boolean>;
  readonly decodeRetries?: number;
  readonly skipFailedSegments?: boolean;
  readonly isAbortError?: (error: unknown) => boolean;
}

export interface StreamAdaptiveCloudChunksResult {
  readonly totalChunks: number;
  readonly totalDurationSec: number;
  readonly peak: number;
  readonly skippedSegments: number;
  readonly vadActivated: boolean;
  readonly vadBackend?: "silero" | "energy";
}

function isAsyncIterable(value: Iterable<unknown> | AsyncIterable<unknown>): value is AsyncIterable<unknown> {
  return Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === "function";
}

function getAsyncSegmentIterator(
  segments: Iterable<unknown> | AsyncIterable<unknown>
): AsyncIterator<unknown> {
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

export async function streamAdaptiveCloudChunks(
  segments: Iterable<unknown> | AsyncIterable<unknown>,
  options: StreamAdaptiveCloudChunksOptions
): Promise<StreamAdaptiveCloudChunksResult> {
  const sampleRate = options.sampleRate ?? VAD_SAMPLE_RATE;
  const plan = resolveChunkPlan(
    options.firstChunkSeconds !== undefined
      ? { chunkSeconds: options.chunkSeconds, firstChunkSeconds: options.firstChunkSeconds }
      : { chunkSeconds: options.chunkSeconds }
  );
  const firstTargetSamples = Math.max(1, Math.round(plan.firstChunkSeconds * sampleRate));
  const regularTargetSamples = Math.max(1, Math.round(plan.chunkSeconds * sampleRate));
  const decodeRetries = options.decodeRetries ?? 0;
  const skipFailedSegments = Boolean(options.skipFailedSegments);

  const iterator = getAsyncSegmentIterator(segments);
  const pcmBuffer = new SlidingPcmBuffer(0);
  let peak = 0;
  let skippedSegments = 0;
  let segmentIndex = 0;
  let streamExhausted = false;
  let iteratorHandedOff = false;

  const pullNextDecoded = async (): Promise<boolean> => {
    while (!streamExhausted) {
      const next = await iterator.next();
      if (next.done) {
        streamExhausted = true;
        return false;
      }
      const decoded = await decodeSegmentWithRetry({
        segment: next.value,
        segmentIndex,
        decodeSegment: options.decodeSegment,
        decodeRetries,
        skipFailedSegments,
        ...(options.isAbortError ? { isAbortError: options.isAbortError } : {}),
        logLabel: "[BILISCRIPT] asr segment decode failed, skipping"
      });
      segmentIndex += 1;
      if (decoded.skipped) {
        skippedSegments += 1;
        continue;
      }
      const mono = decoded.mono;
      if (!mono || mono.length === 0) {
        continue;
      }
      for (let i = 0; i < mono.length; i += 1) {
        const abs = Math.abs(mono[i] ?? 0);
        if (abs > peak) {
          peak = abs;
        }
      }
      pcmBuffer.append(mono);
      return true;
    }
    return false;
  };

  try {
    while (!streamExhausted && pcmBuffer.end - pcmBuffer.start <= firstTargetSamples) {
      await pullNextDecoded();
    }

    const availableForFirst = pcmBuffer.end - pcmBuffer.start;
    if (!(availableForFirst > 0)) {
      return {
        totalChunks: 0,
        totalDurationSec: 0,
        peak,
        skippedSegments,
        vadActivated: false
      };
    }

    let emittedChunks = 0;
    let cursorSamples = 0;
    let pendingOverlapSamples = 0;
    let firstChunkCutEndSamples = 0;

    if (availableForFirst > firstTargetSamples) {
      const windowBuf = pcmBuffer.slice(pcmBuffer.start, pcmBuffer.start + firstTargetSamples);
      const { cutSamples, nextOverlapSamples } = decideAudioChunkCut(windowBuf, sampleRate);
      const part = cutSamples === windowBuf.length ? windowBuf : windowBuf.subarray(0, cutSamples);
      const chunk0: WavChunk = {
        index: 0,
        startSec: 0,
        durationSec: cutSamples / sampleRate,
        overlapLeadSec: 0,
        wavBlob: encodeWav(part, sampleRate)
      };
      emittedChunks = 1;
      const accepted = await options.onChunk(chunk0);
      if (accepted === false) {
        throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
      }
      firstChunkCutEndSamples = cutSamples;
      const advanceSamples = Math.max(1, cutSamples - nextOverlapSamples);
      cursorSamples = advanceSamples;
      pendingOverlapSamples = nextOverlapSamples;
      pcmBuffer.dropBefore(advanceSamples);

      const switchToVad = await options.onFirstChunkProbe(chunk0);
      if (switchToVad) {
        const remainderStart = Math.min(pcmBuffer.end, firstChunkCutEndSamples);
        const remainingPcm =
          pcmBuffer.end > remainderStart ? [pcmBuffer.slice(remainderStart, pcmBuffer.end)] : [];
        const remainingSegments: AsyncIterable<unknown> = {
          [Symbol.asyncIterator]() {
            iteratorHandedOff = true;
            return iterator;
          }
        };
        const vadRes = await streamVadWavChunks(remainingSegments, {
          sampleRate,
          ...(options.vadOptions ? { vadOptions: options.vadOptions } : {}),
          ...(options.energyOptions ? { energyOptions: options.energyOptions } : {}),
          ...(options.createScorer ? { createScorer: options.createScorer } : {}),
          initialOffsetSamples: firstChunkCutEndSamples,
          initialChunkIndex: 1,
          preloadedPcm: remainingPcm,
          decodeSegment: options.decodeSegment,
          onChunk: options.onChunk,
          decodeRetries,
          skipFailedSegments,
          ...(options.isAbortError ? { isAbortError: options.isAbortError } : {})
        });
        return {
          totalChunks: emittedChunks + vadRes.totalChunks,
          totalDurationSec: firstChunkCutEndSamples / sampleRate + vadRes.totalDurationSec,
          peak: Math.max(peak, vadRes.peak),
          skippedSegments: skippedSegments + vadRes.skippedSegments,
          vadActivated: true,
          vadBackend: vadRes.vadBackend
        };
      }
    } else {
      const tailBuf = pcmBuffer.slice(pcmBuffer.start, pcmBuffer.end);
      const chunk0: WavChunk = {
        index: 0,
        startSec: 0,
        durationSec: tailBuf.length / sampleRate,
        overlapLeadSec: 0,
        wavBlob: encodeWav(tailBuf, sampleRate)
      };
      emittedChunks = 1;
      const accepted = await options.onChunk(chunk0);
      if (accepted === false) {
        throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
      }
      return {
        totalChunks: 1,
        totalDurationSec: tailBuf.length / sampleRate,
        peak,
        skippedSegments,
        vadActivated: false
      };
    }

    while (true) {
      while (pcmBuffer.end - pcmBuffer.start > regularTargetSamples) {
        const windowBuf = pcmBuffer.slice(pcmBuffer.start, pcmBuffer.start + regularTargetSamples);
        const { cutSamples, nextOverlapSamples } = decideAudioChunkCut(windowBuf, sampleRate);
        const part = cutSamples === windowBuf.length ? windowBuf : windowBuf.subarray(0, cutSamples);
        const chunk: WavChunk = {
          index: emittedChunks,
          startSec: cursorSamples / sampleRate,
          durationSec: cutSamples / sampleRate,
          overlapLeadSec: pendingOverlapSamples / sampleRate,
          wavBlob: encodeWav(part, sampleRate)
        };
        emittedChunks += 1;
        const advanceSamples = Math.max(1, cutSamples - nextOverlapSamples);
        cursorSamples += advanceSamples;
        pendingOverlapSamples = nextOverlapSamples;
        pcmBuffer.dropBefore(pcmBuffer.start + advanceSamples);
        const accepted = await options.onChunk(chunk);
        if (accepted === false) {
          throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
        }
      }
      if (streamExhausted) {
        break;
      }
      await pullNextDecoded();
    }

    const tailLen = pcmBuffer.end - pcmBuffer.start;
    if (tailLen > pendingOverlapSamples) {
      const tailBuf = pcmBuffer.slice(pcmBuffer.start, pcmBuffer.end);
      const chunk: WavChunk = {
        index: emittedChunks,
        startSec: cursorSamples / sampleRate,
        durationSec: tailBuf.length / sampleRate,
        overlapLeadSec: pendingOverlapSamples / sampleRate,
        wavBlob: encodeWav(tailBuf, sampleRate)
      };
      emittedChunks += 1;
      cursorSamples += tailBuf.length;
      const accepted = await options.onChunk(chunk);
      if (accepted === false) {
        throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
      }
    }

    return {
      totalChunks: emittedChunks,
      totalDurationSec: pcmBuffer.end / sampleRate,
      peak,
      skippedSegments,
      vadActivated: false
    };
  } finally {
    if (!iteratorHandedOff && !streamExhausted) {
      try {
        await iterator.return?.();
      } catch {
      }
    }
  }
}
