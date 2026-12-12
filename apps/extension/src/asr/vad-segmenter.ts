export const VAD_SAMPLE_RATE = 16000;
export const VAD_FRAME_SAMPLES = 512;
export const VAD_FRAME_SEC = VAD_FRAME_SAMPLES / VAD_SAMPLE_RATE;

export const VAD_TARGET_MIN_SEC = 8;
export const VAD_TARGET_MAX_SEC = 15;
export const VAD_HARD_MAX_SEC = 25;
export const VAD_VALLEY_SEARCH_START_SEC = 15;

export const DEFAULT_VAD_SPEECH_THRESHOLD = 0.5;
export const DEFAULT_VAD_NEG_THRESHOLD = 0.35;
export const DEFAULT_VAD_MIN_SPEECH_SEC = 0.25;
export const DEFAULT_VAD_MIN_SILENCE_SEC = 0.3;
export const DEFAULT_VAD_SPEECH_PAD_SEC = 0.12;
export const DEFAULT_VAD_MAX_MERGE_GAP_SEC = 2.0;

export interface VadSegmenterOptions {
  readonly sampleRate?: number;
  readonly frameSamples?: number;
  readonly speechThreshold?: number;
  readonly negThreshold?: number;
  readonly minSpeechSec?: number;
  readonly minSilenceSec?: number;
  readonly speechPadSec?: number;
  readonly targetMinSec?: number;
  readonly targetMaxSec?: number;
  readonly hardMaxSec?: number;
  readonly valleySearchStartSec?: number;
  readonly maxMergeGapSec?: number;
}

export interface VadSpeechSegment {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly startSample: number;
  readonly endSample: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
}

export interface ResolvedVadOptions {
  readonly sampleRate: number;
  readonly frameSamples: number;
  readonly frameSec: number;
  readonly speechThreshold: number;
  readonly negThreshold: number;
  readonly minSpeechFrames: number;
  readonly minSilenceFrames: number;
  readonly speechPadFrames: number;
  readonly targetMinFrames: number;
  readonly targetMaxFrames: number;
  readonly hardMaxFrames: number;
  readonly valleySearchStartFrames: number;
  readonly maxMergeGapFrames: number;
}

export function resolveVadSegmenterOptions(options: VadSegmenterOptions = {}): ResolvedVadOptions {
  const sampleRate =
    typeof options.sampleRate === "number" && options.sampleRate > 0
      ? Math.round(options.sampleRate)
      : VAD_SAMPLE_RATE;
  const frameSamples =
    typeof options.frameSamples === "number" && options.frameSamples > 0
      ? Math.round(options.frameSamples)
      : VAD_FRAME_SAMPLES;
  const frameSec = frameSamples / sampleRate;
  const toFrames = (sec: number, min = 1): number => Math.max(min, Math.round(sec / frameSec));

  const speechThreshold =
    typeof options.speechThreshold === "number" && Number.isFinite(options.speechThreshold)
      ? Math.min(1, Math.max(0.05, options.speechThreshold))
      : DEFAULT_VAD_SPEECH_THRESHOLD;
  const rawNeg =
    typeof options.negThreshold === "number" && Number.isFinite(options.negThreshold)
      ? options.negThreshold
      : Math.min(DEFAULT_VAD_NEG_THRESHOLD, speechThreshold - 0.1);
  const negThreshold = Math.min(speechThreshold, Math.max(0.01, rawNeg));

  const targetMinSec =
    typeof options.targetMinSec === "number" && options.targetMinSec > 0
      ? options.targetMinSec
      : VAD_TARGET_MIN_SEC;
  const targetMaxSec =
    typeof options.targetMaxSec === "number" && options.targetMaxSec >= targetMinSec
      ? options.targetMaxSec
      : Math.max(targetMinSec, VAD_TARGET_MAX_SEC);
  const hardMaxSec =
    typeof options.hardMaxSec === "number" && options.hardMaxSec >= targetMaxSec
      ? options.hardMaxSec
      : Math.max(targetMaxSec, VAD_HARD_MAX_SEC);
  const valleySearchStartSec =
    typeof options.valleySearchStartSec === "number" &&
    options.valleySearchStartSec > 0 &&
    options.valleySearchStartSec < hardMaxSec
      ? options.valleySearchStartSec
      : Math.min(targetMaxSec, VAD_VALLEY_SEARCH_START_SEC);
  const minSpeechSec =
    typeof options.minSpeechSec === "number" && options.minSpeechSec >= 0
      ? options.minSpeechSec
      : DEFAULT_VAD_MIN_SPEECH_SEC;
  const minSilenceSec =
    typeof options.minSilenceSec === "number" && options.minSilenceSec >= 0
      ? options.minSilenceSec
      : DEFAULT_VAD_MIN_SILENCE_SEC;
  const speechPadSec =
    typeof options.speechPadSec === "number" && options.speechPadSec >= 0
      ? options.speechPadSec
      : DEFAULT_VAD_SPEECH_PAD_SEC;
  const maxMergeGapSec =
    typeof options.maxMergeGapSec === "number" && options.maxMergeGapSec >= 0
      ? options.maxMergeGapSec
      : DEFAULT_VAD_MAX_MERGE_GAP_SEC;

  return {
    sampleRate,
    frameSamples,
    frameSec,
    speechThreshold,
    negThreshold,
    minSpeechFrames: toFrames(minSpeechSec, 1),
    minSilenceFrames: toFrames(minSilenceSec, 1),
    speechPadFrames: toFrames(speechPadSec, 0),
    targetMinFrames: toFrames(targetMinSec, 1),
    targetMaxFrames: toFrames(targetMaxSec, 1),
    hardMaxFrames: Math.floor(hardMaxSec / frameSec),
    valleySearchStartFrames: toFrames(valleySearchStartSec, 1),
    maxMergeGapFrames: toFrames(maxMergeGapSec, 0)
  };
}

interface FrameSpan {
  startFrame: number;
  endFrame: number;
}

function makeSegment(
  startFrame: number,
  endFrame: number,
  opts: ResolvedVadOptions,
  baseSampleOffset: number,
  maxSample?: number
): VadSpeechSegment {
  const startSample = Math.max(0, baseSampleOffset + startFrame * opts.frameSamples);
  const rawEndSample = Math.max(startSample, baseSampleOffset + endFrame * opts.frameSamples);
  const endSample =
    typeof maxSample === "number" && Number.isFinite(maxSample)
      ? Math.max(startSample, Math.min(rawEndSample, maxSample))
      : rawEndSample;
  const startSec = startSample / opts.sampleRate;
  const endSec = endSample / opts.sampleRate;
  return {
    startFrame,
    endFrame,
    startSample,
    endSample,
    startSec,
    endSec,
    durationSec: Math.max(0, endSec - startSec)
  };
}

export function findLowestProbabilityValleyFrame(
  readProb: (frameIndex: number) => number,
  searchStartFrame: number,
  searchEndFrame: number
): number {
  const lo = Math.floor(searchStartFrame);
  const hi = Math.floor(searchEndFrame);
  if (hi <= lo) {
    return lo;
  }

  let bestFrame = hi;
  let bestSmooth = Number.POSITIVE_INFINITY;
  let bestRaw = Number.POSITIVE_INFINITY;

  for (let f = lo; f <= hi; f += 1) {
    const raw = readProb(f);
    const left = f > lo ? readProb(f - 1) : raw;
    const right = f < hi ? readProb(f + 1) : raw;
    const smooth = (left + raw + right) / 3;
    if (
      smooth < bestSmooth - 1e-6 ||
      (Math.abs(smooth - bestSmooth) <= 1e-6 && raw < bestRaw - 1e-6)
    ) {
      bestSmooth = smooth;
      bestRaw = raw;
      bestFrame = f;
    }
  }
  return bestFrame;
}

export interface StreamingVadSegmenter {
  readonly options: ResolvedVadOptions;
  pushFrame(prob: number): VadSpeechSegment[];
  flush(totalSamples?: number): VadSpeechSegment[];
  getRetainedStartSample(): number;
}

export function createStreamingVadSegmenter(
  options: VadSegmenterOptions = {},
  initialSampleOffset = 0
): StreamingVadSegmenter {
  const opts = resolveVadSegmenterOptions(options);
  const baseSampleOffset = Math.max(0, Math.floor(initialSampleOffset));
  let currentFrame = 0;

  let probBaseFrame = 0;
  const probRing: number[] = [];

  let inSpeech = false;
  let speechStartFrame = -1;
  let silenceStartFrame = -1;

  let pending: FrameSpan | null = null;
  let lastEmittedEndFrame = 0;

  function readProb(frameIndex: number): number {
    const idx = frameIndex - probBaseFrame;
    if (idx < 0 || idx >= probRing.length) {
      return 1;
    }
    return probRing[idx] ?? 1;
  }

  function getRetainedStartFrame(): number {
    let minFrame = currentFrame - opts.speechPadFrames - 1;
    if (pending && pending.startFrame < minFrame) {
      minFrame = pending.startFrame;
    }
    if (inSpeech && speechStartFrame >= 0) {
      const paddedSpeechStart = Math.max(lastEmittedEndFrame, speechStartFrame - opts.speechPadFrames);
      if (paddedSpeechStart < minFrame) {
        minFrame = paddedSpeechStart;
      }
    }
    return Math.max(0, minFrame);
  }

  function trimProbRing(): void {
    const retainFrom = getRetainedStartFrame();
    const drop = retainFrom - probBaseFrame;
    if (drop > 256) {
      probRing.splice(0, drop);
      probBaseFrame += drop;
    }
  }

  function emitSpanWithHardCap(
    span: FrameSpan,
    emitted: VadSpeechSegment[],
    maxSample?: number
  ): void {
    let cursor = Math.max(lastEmittedEndFrame, span.startFrame);
    const end = span.endFrame;
    if (end <= cursor) {
      return;
    }
    while (end - cursor > opts.hardMaxFrames) {
      const searchStart = cursor + opts.valleySearchStartFrames;
      const searchEnd = cursor + opts.hardMaxFrames;
      const cutFrame = findLowestProbabilityValleyFrame(readProb, searchStart, searchEnd);
      const safeCut = Math.max(cursor + 1, Math.min(end - 1, cutFrame));
      emitted.push(makeSegment(cursor, safeCut, opts, baseSampleOffset, maxSample));
      lastEmittedEndFrame = safeCut;
      cursor = safeCut;
    }
    if (end > cursor) {
      emitted.push(makeSegment(cursor, end, opts, baseSampleOffset, maxSample));
      lastEmittedEndFrame = end;
    }
  }

  function pushRawSpeechSpan(
    rawStart: number,
    rawEnd: number,
    emitted: VadSpeechSegment[],
    maxSample?: number
  ): void {
    if (rawEnd - rawStart < opts.minSpeechFrames) {
      return;
    }
    const paddedStart = Math.max(
      lastEmittedEndFrame,
      pending ? pending.endFrame : lastEmittedEndFrame,
      rawStart - opts.speechPadFrames
    );
    const paddedEnd = Math.min(currentFrame, rawEnd + opts.speechPadFrames);
    if (paddedEnd <= paddedStart) {
      return;
    }

    if (!pending) {
      pending = { startFrame: paddedStart, endFrame: paddedEnd };
      while (pending && pending.endFrame - pending.startFrame > opts.hardMaxFrames) {
        const cutFrame = findLowestProbabilityValleyFrame(
          readProb,
          pending.startFrame + opts.valleySearchStartFrames,
          pending.startFrame + opts.hardMaxFrames
        );
        const safeCut = Math.max(pending.startFrame + 1, Math.min(pending.endFrame - 1, cutFrame));
        emitted.push(makeSegment(pending.startFrame, safeCut, opts, baseSampleOffset, maxSample));
        lastEmittedEndFrame = safeCut;
        pending = { startFrame: safeCut, endFrame: pending.endFrame };
      }
      return;
    }

    const gap = paddedStart - pending.endFrame;
    const currentDur = pending.endFrame - pending.startFrame;
    const nextDur = paddedEnd - paddedStart;
    const combinedDur = paddedEnd - pending.startFrame;

    const shouldMerge =
      gap <= opts.maxMergeGapFrames &&
      combinedDur <= opts.targetMaxFrames &&
      (currentDur < opts.targetMinFrames || nextDur < opts.targetMinFrames);

    if (shouldMerge) {
      pending = { startFrame: pending.startFrame, endFrame: paddedEnd };
      return;
    }

    emitSpanWithHardCap(pending, emitted, maxSample);
    pending = { startFrame: Math.max(lastEmittedEndFrame, paddedStart), endFrame: paddedEnd };
    while (pending && pending.endFrame - pending.startFrame > opts.hardMaxFrames) {
      const cutFrame = findLowestProbabilityValleyFrame(
        readProb,
        pending.startFrame + opts.valleySearchStartFrames,
        pending.startFrame + opts.hardMaxFrames
      );
      const safeCut = Math.max(pending.startFrame + 1, Math.min(pending.endFrame - 1, cutFrame));
      emitted.push(makeSegment(pending.startFrame, safeCut, opts, baseSampleOffset, maxSample));
      lastEmittedEndFrame = safeCut;
      pending = { startFrame: safeCut, endFrame: pending.endFrame };
    }
  }

  function handleLiveHardCap(emitted: VadSpeechSegment[]): void {
    if (!inSpeech || speechStartFrame < 0) {
      return;
    }
    const activeStart = Math.max(lastEmittedEndFrame, speechStartFrame - opts.speechPadFrames);
    if (
      pending &&
      (activeStart - pending.endFrame > opts.maxMergeGapFrames ||
        currentFrame - pending.startFrame > opts.targetMaxFrames)
    ) {
      emitSpanWithHardCap(pending, emitted);
      pending = null;
    }

    const spanStart = Math.max(lastEmittedEndFrame, speechStartFrame - opts.speechPadFrames);
    if (currentFrame - spanStart < opts.hardMaxFrames) {
      return;
    }

    const searchStart = spanStart + opts.valleySearchStartFrames;
    const searchEnd = Math.min(currentFrame, spanStart + opts.hardMaxFrames);
    const cutFrame = findLowestProbabilityValleyFrame(readProb, searchStart, searchEnd);
    const safeCut = Math.max(spanStart + 1, Math.min(currentFrame, cutFrame));

    emitted.push(makeSegment(spanStart, safeCut, opts, baseSampleOffset));
    lastEmittedEndFrame = safeCut;
    pending = null;
    speechStartFrame = safeCut;
    if (silenceStartFrame >= 0 && silenceStartFrame < safeCut) {
      silenceStartFrame = safeCut;
    }
  }

  return {
    options: opts,

    pushFrame(rawProb: number): VadSpeechSegment[] {
      const prob = Number.isFinite(rawProb) ? Math.min(1, Math.max(0, rawProb)) : 0;
      const frameIdx = currentFrame;
      probRing.push(prob);
      currentFrame += 1;

      const emitted: VadSpeechSegment[] = [];

      if (prob >= opts.speechThreshold) {
        if (!inSpeech) {
          inSpeech = true;
          speechStartFrame = frameIdx;
          silenceStartFrame = -1;
        } else {
          silenceStartFrame = -1;
        }
      } else if (inSpeech) {
        if (prob < opts.negThreshold) {
          if (silenceStartFrame < 0) {
            silenceStartFrame = frameIdx;
          }
          if (frameIdx + 1 - silenceStartFrame >= opts.minSilenceFrames) {
            const rawStart = speechStartFrame;
            const rawEnd = silenceStartFrame;
            inSpeech = false;
            speechStartFrame = -1;
            silenceStartFrame = -1;
            pushRawSpeechSpan(rawStart, rawEnd, emitted);
          }
        } else {
          silenceStartFrame = -1;
        }
      }

      if (inSpeech) {
        handleLiveHardCap(emitted);
      } else if (pending && currentFrame - pending.endFrame > opts.maxMergeGapFrames) {
        emitSpanWithHardCap(pending, emitted);
        pending = null;
      }

      trimProbRing();
      return emitted;
    },

    flush(totalSamples?: number): VadSpeechSegment[] {
      const emitted: VadSpeechSegment[] = [];
      if (inSpeech && speechStartFrame >= 0) {
        const rawEnd = silenceStartFrame >= 0 ? silenceStartFrame : currentFrame;
        const rawStart = speechStartFrame;
        inSpeech = false;
        speechStartFrame = -1;
        silenceStartFrame = -1;
        pushRawSpeechSpan(rawStart, rawEnd, emitted, totalSamples);
      }
      if (pending) {
        emitSpanWithHardCap(pending, emitted, totalSamples);
        pending = null;
      }
      probRing.length = 0;
      probBaseFrame = currentFrame;
      return emitted;
    },

    getRetainedStartSample(): number {
      return baseSampleOffset + getRetainedStartFrame() * opts.frameSamples;
    }
  };
}

export function segmentSpeechProbabilities(
  probabilities: ReadonlyArray<number> | Float32Array,
  options: VadSegmenterOptions = {},
  totalSamples?: number
): VadSpeechSegment[] {
  const segmenter = createStreamingVadSegmenter(options);
  const out: VadSpeechSegment[] = [];
  for (let i = 0; i < probabilities.length; i += 1) {
    const chunk = segmenter.pushFrame(probabilities[i] ?? 0);
    for (const seg of chunk) {
      out.push(seg);
    }
  }
  const tail = segmenter.flush(totalSamples);
  for (const seg of tail) {
    out.push(seg);
  }
  return out;
}
