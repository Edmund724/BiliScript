import { VAD_FRAME_SAMPLES } from "./vad-segmenter.js";

export interface VadFrameScorer {
  readonly kind: "silero" | "energy";
  scoreFrame(frame: Float32Array): Promise<number> | number;
  reset(): void;
  dispose(): Promise<void> | void;
}

export interface EnergyVadOptions {
  readonly minNoiseFloorRms?: number;
  readonly maxNoiseFloorRms?: number;
  readonly initialNoiseFloorRms?: number;
  readonly absoluteSilenceRms?: number;
  readonly snrMidpoint?: number;
  readonly snrSlope?: number;
}

const DEFAULT_MIN_NOISE_FLOOR_RMS = 0.004;
const DEFAULT_MAX_NOISE_FLOOR_RMS = 0.06;
const DEFAULT_INITIAL_NOISE_FLOOR_RMS = 0.005;
const DEFAULT_ABSOLUTE_SILENCE_RMS = 0.006;
const DEFAULT_SNR_MIDPOINT = 2.2;
const DEFAULT_SNR_SLOPE = 2.4;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeCenteredFrameRms(frame: Float32Array): number {
  const n = frame.length;
  if (n === 0) {
    return 0;
  }
  let mean = 0;
  for (let i = 0; i < n; i += 1) {
    mean += frame[i] ?? 0;
  }
  mean /= n;

  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const centered = (frame[i] ?? 0) - mean;
    sumSq += centered * centered;
  }
  return Math.sqrt(sumSq / n);
}

export function createEnergyVadScorer(options: EnergyVadOptions = {}): VadFrameScorer {
  const minFloor =
    typeof options.minNoiseFloorRms === "number" && options.minNoiseFloorRms > 0
      ? options.minNoiseFloorRms
      : DEFAULT_MIN_NOISE_FLOOR_RMS;
  const maxFloor =
    typeof options.maxNoiseFloorRms === "number" && options.maxNoiseFloorRms >= minFloor
      ? options.maxNoiseFloorRms
      : DEFAULT_MAX_NOISE_FLOOR_RMS;
  const initialFloor = clamp(
    typeof options.initialNoiseFloorRms === "number" && options.initialNoiseFloorRms > 0
      ? options.initialNoiseFloorRms
      : DEFAULT_INITIAL_NOISE_FLOOR_RMS,
    minFloor,
    maxFloor
  );
  const absSilenceRms =
    typeof options.absoluteSilenceRms === "number" && options.absoluteSilenceRms > 0
      ? options.absoluteSilenceRms
      : DEFAULT_ABSOLUTE_SILENCE_RMS;
  const snrMidpoint =
    typeof options.snrMidpoint === "number" && options.snrMidpoint > 1
      ? options.snrMidpoint
      : DEFAULT_SNR_MIDPOINT;
  const snrSlope =
    typeof options.snrSlope === "number" && options.snrSlope > 0
      ? options.snrSlope
      : DEFAULT_SNR_SLOPE;

  let noiseFloor = initialFloor;
  let steadyHighCount = 0;
  let prevRms = 0;

  return {
    kind: "energy",

    scoreFrame(frame: Float32Array): number {
      const rms = computeCenteredFrameRms(frame);
      if (rms < absSilenceRms) {
        noiseFloor = clamp(noiseFloor * 0.92 + rms * 0.08, minFloor, maxFloor);
        steadyHighCount = 0;
        prevRms = rms;
        return clamp((rms / absSilenceRms) * 0.1, 0, 0.1);
      }

      const relDelta = prevRms > 1e-6 ? Math.abs(rms - prevRms) / Math.max(rms, prevRms) : 1;
      prevRms = rms;
      if (relDelta < 0.08) {
        steadyHighCount += 1;
      } else {
        steadyHighCount = Math.max(0, steadyHighCount - 2);
      }

      const snr = rms / Math.max(noiseFloor, minFloor);
      const prob = 1 / (1 + Math.exp(-snrSlope * (snr - snrMidpoint)));

      if (rms < noiseFloor) {
        noiseFloor = clamp(noiseFloor * 0.9 + rms * 0.1, minFloor, maxFloor);
      } else if (snr < 2.2) {
        noiseFloor = clamp(noiseFloor * 0.96 + rms * 0.04, minFloor, maxFloor);
      } else if (steadyHighCount >= 24) {
        noiseFloor = clamp(noiseFloor * 0.9 + rms * 0.1, minFloor, maxFloor);
      }

      return clamp(prob, 0, 1);
    },

    reset(): void {
      noiseFloor = initialFloor;
      steadyHighCount = 0;
      prevRms = 0;
    },

    dispose(): void {
    }
  };
}

export function scorePcmWithEnergyVad(
  pcm16k: Float32Array,
  options: EnergyVadOptions = {},
  frameSamples = VAD_FRAME_SAMPLES
): Float32Array {
  const scorer = createEnergyVadScorer(options);
  const frameCount = Math.ceil(pcm16k.length / frameSamples);
  const probs = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i += 1) {
    const start = i * frameSamples;
    const end = Math.min(start + frameSamples, pcm16k.length);
    const slice = pcm16k.subarray(start, end);
    const result = scorer.scoreFrame(slice);
    probs[i] = typeof result === "number" ? result : 0;
  }
  return probs;
}
