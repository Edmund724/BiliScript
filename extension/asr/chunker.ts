import { encodeWavBytes } from "./wav-encode.js";
import { ASR_PENDING_CHUNKS_LIMIT_MESSAGE } from "./protocol.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";

export interface AudioChunkPlan {
  firstChunkSeconds: number;
  chunkSeconds: number;
}

export type AudioChunkPlanInput = {
  firstChunkSeconds?: number;
  chunkSeconds: number;
};

export type ChunkPlan = AudioChunkPlan;

export interface ChunkSpec {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec: number;
}

export interface WavChunk extends ChunkSpec {
  wavBlob: Blob;
  pcm16k?: Float32Array;
}

export const SOFT_CUT_LOOKBACK_SEC = 8;
export const SOFT_CUT_WINDOW_SEC = 0.28;
export const SOFT_CUT_STEP_SEC = 0.02;
export const SILENCE_RMS_THRESHOLD = 0.008;
export const SILENCE_MEDIAN_RATIO = 0.15;
export const FALLBACK_OVERLAP_SEC = 1.5;

export interface AudioChunkCutDecision {
  cutSamples: number;
  nextOverlapSamples: number;
}

export interface DecodedAudioDiagnostic {
  durationSec: number;
  peak: number;
}

export interface DecodedAudioBuffer {
  sampleRate: number;
  length: number;
  getChannelData(channel: number): Float32Array;
  diagnostic?: DecodedAudioDiagnostic;
}

export function encodeWav(monoFloat32: Float32Array, sampleRate = 16000): Blob {
  return new Blob([encodeWavBytes(monoFloat32, sampleRate)], { type: "audio/wav" });
}

export function resolveChunkPlan(plan: AudioChunkPlanInput | null | undefined): AudioChunkPlan {
  const chunkSeconds = Number(plan?.chunkSeconds) > 0 ? Number(plan?.chunkSeconds) : 0;
  if (!(chunkSeconds > 0)) {
    return { firstChunkSeconds: 0, chunkSeconds: 0 };
  }
  const rawFirst = Number(plan?.firstChunkSeconds);
  const firstChunkSeconds = rawFirst > 0 ? rawFirst : chunkSeconds;
  return { firstChunkSeconds, chunkSeconds };
}

export function estimateChunkIndexAtTime(timeSec: number, plan: AudioChunkPlanInput): number {
  const safeTime = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : 0;
  const { firstChunkSeconds, chunkSeconds } = resolveChunkPlan(plan);
  if (!(chunkSeconds > 0) || safeTime < firstChunkSeconds) {
    return 0;
  }
  return 1 + Math.floor((safeTime - firstChunkSeconds) / chunkSeconds);
}

export function decideChunks(totalDurationSec: number, plan: AudioChunkPlanInput): ChunkSpec[] {
  const total = Number(totalDurationSec);
  if (!(total > 0)) return [];
  const { firstChunkSeconds, chunkSeconds } = resolveChunkPlan(plan);
  if (!(chunkSeconds > 0)) {
    return [{ index: 0, startSec: 0, durationSec: total, overlapLeadSec: 0 }];
  }

  const chunks: ChunkSpec[] = [];
  let start = 0;
  let index = 0;
  while (total - start > 1e-9) {
    const targetSec = index === 0 ? firstChunkSeconds : chunkSeconds;
    const end = Math.min(start + targetSec, total);
    chunks.push({ index, startSec: start, durationSec: end - start, overlapLeadSec: 0 });
    start = end;
    index += 1;
  }
  return chunks;
}

export function decideAudioChunkCut(
  chunkSamplesBuf: Float32Array,
  sampleRate = 16000
): AudioChunkCutDecision {
  const targetSamples = chunkSamplesBuf.length;
  const rate = Number(sampleRate) > 0 ? Number(sampleRate) : 16000;
  const winSamples = Math.max(1, Math.round(SOFT_CUT_WINDOW_SEC * rate));
  const stepSamples = Math.max(1, Math.round(SOFT_CUT_STEP_SEC * rate));
  const fallbackOverlapSamples = Math.max(0, Math.round(FALLBACK_OVERLAP_SEC * rate));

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

  const lookbackSamples = Math.min(targetSamples, Math.round(SOFT_CUT_LOOKBACK_SEC * rate));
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

export function buildChunkPlan(providerType: string): AudioChunkPlan {
  if (providerType === "openai-transcriptions") {
    return { firstChunkSeconds: 15, chunkSeconds: 60 };
  }
  if (providerType === "dashscope-paraformer") {
    return { firstChunkSeconds: 15, chunkSeconds: 60 };
  }
  if (providerType === "tencent-asr") {
    return { firstChunkSeconds: 15, chunkSeconds: 60 };
  }
  if (providerType === "deepseek-asr") {
    return { firstChunkSeconds: 25, chunkSeconds: 25 };
  }
  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    providerType === "builtin-offline"
  ) {
    return { firstChunkSeconds: 10, chunkSeconds: 15 };
  }
  return { firstChunkSeconds: 0, chunkSeconds: 0 };
}

export function makeDecodedBuffer(
  channelData: Float32Array,
  { sampleRate = 16000, diagnostic }: { sampleRate?: number; diagnostic?: DecodedAudioDiagnostic } = {}
): DecodedAudioBuffer {
  return {
    sampleRate,
    length: channelData.length,
    getChannelData: () => channelData,
    ...(diagnostic !== undefined ? { diagnostic } : {})
  };
}

export function assertDecodedAudioNotSilent({ durationSec, peak }: DecodedAudioDiagnostic): void {
  if (Number.isFinite(peak) && peak < 0.001 && durationSec > 0) {
    throw new Error(
      `音频解码失败：解码结果疑似静音（时长 ${durationSec}s、峰值幅度 ${peak}）`
    );
  }
}

export function validateDecodedAudio(audioBuffer: DecodedAudioBuffer): number {
  const diag = audioBuffer?.diagnostic;
  if (diag) {
    assertDecodedAudioNotSilent(diag);
  }

  const totalDurationSec = audioBuffer.length / audioBuffer.sampleRate;
  if (!(totalDurationSec > 0)) {
    throw new Error(
      `音频解码失败：解码结果时长为零（采样数 ${audioBuffer?.length ?? 0}、采样率 ${audioBuffer?.sampleRate}）`
    );
  }
  return totalDurationSec;
}

interface PcmSoftCutStep {
  chunk: WavChunk;
  advanceSamples: number;
}

class PcmSoftCutCursor {
  private readonly sampleRate: number;
  private readonly firstTargetSamples: number;
  private readonly regularTargetSamples: number;
  private readonly splitEnabled: boolean;
  private readonly skipWavEncode: boolean;
  private cursorSamples = 0;
  private pendingOverlapSamples = 0;
  private emittedCount = 0;

  constructor(plan: AudioChunkPlanInput, sampleRate: number, skipWavEncode = false) {
    const resolved = resolveChunkPlan(plan);
    this.sampleRate = sampleRate;
    this.splitEnabled = resolved.chunkSeconds > 0;
    this.skipWavEncode =
      !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
      skipWavEncode;
    this.regularTargetSamples = this.splitEnabled ? Math.round(resolved.chunkSeconds * sampleRate) : 0;
    this.firstTargetSamples = this.splitEnabled ? Math.round(resolved.firstChunkSeconds * sampleRate) : 0;
  }

  get emitted(): number {
    return this.emittedCount;
  }

  nextTargetSamples(): number {
    if (!this.splitEnabled) {
      return 0;
    }
    return this.emittedCount === 0 ? this.firstTargetSamples : this.regularTargetSamples;
  }

  canCut(availableSamples: number): boolean {
    if (!this.splitEnabled) {
      return false;
    }
    return availableSamples > this.nextTargetSamples();
  }

  cutNext(windowBuf: Float32Array): PcmSoftCutStep {
    const { cutSamples, nextOverlapSamples } = decideAudioChunkCut(windowBuf, this.sampleRate);
    const part = cutSamples === windowBuf.length ? windowBuf : windowBuf.subarray(0, cutSamples);
    const chunk = this.buildChunk(part, cutSamples, this.pendingOverlapSamples);
    const advanceSamples = Math.max(1, cutSamples - nextOverlapSamples);
    this.cursorSamples += advanceSamples;
    this.pendingOverlapSamples = nextOverlapSamples;
    return { chunk, advanceSamples };
  }

  hasTail(availableSamples: number): boolean {
    if (!(availableSamples > 0)) {
      return false;
    }
    if (!this.splitEnabled) {
      return true;
    }
    return this.emittedCount === 0 || availableSamples > this.pendingOverlapSamples;
  }

  takeTail(tailBuf: Float32Array): WavChunk {
    const overlapSamples = this.splitEnabled ? this.pendingOverlapSamples : 0;
    const chunk = this.buildChunk(tailBuf, tailBuf.length, overlapSamples);
    this.cursorSamples += tailBuf.length;
    this.pendingOverlapSamples = 0;
    return chunk;
  }

  private buildChunk(pcm: Float32Array, durationSamples: number, overlapSamples: number): WavChunk {
    const index = this.emittedCount;
    this.emittedCount += 1;
    if (
      !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
      this.skipWavEncode
    ) {
      const pcm16k =
        pcm.byteOffset === 0 && pcm.byteLength === pcm.buffer.byteLength ? pcm : pcm.slice();
      return {
        index,
        startSec: this.cursorSamples / this.sampleRate,
        durationSec: durationSamples / this.sampleRate,
        overlapLeadSec: overlapSamples / this.sampleRate,
        wavBlob: new Blob([], { type: "audio/wav" }),
        pcm16k
      };
    }
    return {
      index,
      startSec: this.cursorSamples / this.sampleRate,
      durationSec: durationSamples / this.sampleRate,
      overlapLeadSec: overlapSamples / this.sampleRate,
      wavBlob: encodeWav(pcm, this.sampleRate)
    };
  }
}

export function buildWavChunks(audioBuffer: DecodedAudioBuffer, plan: AudioChunkPlanInput): WavChunk[] {
  validateDecodedAudio(audioBuffer);
  const channelData = audioBuffer.getChannelData(0);
  const sampleRate = audioBuffer.sampleRate;
  const cursor = new PcmSoftCutCursor(plan, sampleRate);
  const chunks: WavChunk[] = [];
  let offset = 0;

  while (cursor.canCut(channelData.length - offset)) {
    const targetSamples = cursor.nextTargetSamples();
    const step = cursor.cutNext(channelData.subarray(offset, offset + targetSamples));
    chunks.push(step.chunk);
    offset += step.advanceSamples;
  }

  if (cursor.hasTail(channelData.length - offset)) {
    chunks.push(cursor.takeTail(channelData.subarray(offset)));
  }

  return chunks;
}

export interface StreamWavChunksOptions {
  chunkSeconds: number;
  firstChunkSeconds?: number;
  sampleRate?: number;
  skipWavEncode?: boolean;
  decodeSegment: (segment: unknown) => Promise<Float32Array>;
  onChunk: (chunk: WavChunk) => boolean | void | Promise<boolean | void>;
  decodeRetries?: number;
  skipFailedSegments?: boolean;
  isAbortError?: (error: unknown) => boolean;
}

export interface StreamWavChunksResult {
  totalChunks: number;
  totalDurationSec: number;
  peak: number;
  skippedSegments: number;
}

export async function streamWavChunks(
  segments: Iterable<unknown> | AsyncIterable<unknown>,
  options: StreamWavChunksOptions
): Promise<StreamWavChunksResult> {
  const {
    chunkSeconds,
    firstChunkSeconds,
    sampleRate = 16000,
    decodeSegment,
    onChunk,
    decodeRetries = 0,
    skipFailedSegments = false,
    isAbortError
  } = options;
  const cursor = new PcmSoftCutCursor(
    firstChunkSeconds !== undefined ? { chunkSeconds, firstChunkSeconds } : { chunkSeconds },
    sampleRate,
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
      Boolean(options.skipWavEncode)
  );

  const parts: Array<Float32Array | null> = [];
  let partsLen = 0;
  let totalLen = 0;
  let peak = 0;
  let skippedSegments = 0;

  const peekSamples = (need: number): Float32Array => {
    const out = new Float32Array(need);
    let off = 0;
    let remaining = need;
    for (let i = 0; i < parts.length && remaining > 0; i += 1) {
      const head = parts[i];
      if (!head) continue;
      const take = Math.min(remaining, head.length);
      out.set(head.subarray(0, take), off);
      off += take;
      remaining -= take;
    }
    return out;
  };

  const dropSamples = (dropCount: number): void => {
    let remaining = dropCount;
    let i = 0;
    for (; i < parts.length && remaining > 0; i += 1) {
      const head = parts[i];
      if (!head) continue;
      const take = Math.min(remaining, head.length);
      remaining -= take;
      if (take === head.length) {
        parts[i] = null;
      } else {
        parts[i] = head.subarray(take);
        i += 1;
        break;
      }
    }
    let drop = 0;
    while (drop < i && parts[drop] === null) drop += 1;
    if (drop > 0) parts.splice(0, drop);
  };

  const decodeWithDowngrade = async (
    segment: unknown,
    segmentIndex: number
  ): Promise<{ mono: Float32Array | null }> => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= decodeRetries; attempt += 1) {
      try {
        return { mono: await decodeSegment(segment) };
      } catch (error) {
        if (typeof isAbortError === "function" && isAbortError(error)) {
          throw error;
        }
        lastError = error;
      }
    }
    if (!skipFailedSegments) {
      throw lastError;
    }
    skippedSegments += 1;
    logWarn("[BILISCRIPT] asr segment decode failed, skipping", {
      segmentIndex,
      attempts: decodeRetries + 1,
      error: getErrorMessage(lastError)
    });
    return { mono: null };
  };

  let segmentIndex = 0;
  for await (const segment of segments) {
    const { mono: segMono } = await decodeWithDowngrade(segment, segmentIndex);
    segmentIndex += 1;
    if (!(segMono && segMono.length > 0)) {
      continue;
    }
    for (let i = 0; i < segMono.length; i += 1) {
      const abs = Math.abs(segMono[i] ?? 0);
      if (abs > peak) peak = abs;
    }
    parts.push(segMono);
    partsLen += segMono.length;
    totalLen += segMono.length;

    while (cursor.canCut(partsLen)) {
      const windowBuf = peekSamples(cursor.nextTargetSamples());
      const step = cursor.cutNext(windowBuf);
      dropSamples(step.advanceSamples);
      partsLen -= step.advanceSamples;
      if ((await onChunk(step.chunk)) === false) {
        throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
      }
    }
  }

  if (cursor.hasTail(partsLen)) {
    const tailPart = peekSamples(partsLen);
    dropSamples(partsLen);
    partsLen = 0;
    if ((await onChunk(cursor.takeTail(tailPart))) === false) {
      throw new Error(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
    }
  }

  const totalDurationSec = totalLen / sampleRate;
  assertDecodedAudioNotSilent({ durationSec: totalDurationSec, peak });
  return { totalChunks: cursor.emitted, totalDurationSec, peak, skippedSegments };
}
