import { encodeWavBytes } from "./wav-encode.js";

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

export function buildChunkPlan(providerType: string): AudioChunkPlan {
  if (providerType === "bcut-asr") {
    return { firstChunkSeconds: 300, chunkSeconds: 300 };
  }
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
