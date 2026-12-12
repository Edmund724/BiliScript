export const SENSEVOICE_SAMPLE_RATE = 16000 as const;
export const SENSEVOICE_FRAME_LENGTH_SAMPLES = 400 as const;
export const SENSEVOICE_FRAME_SHIFT_SAMPLES = 160 as const;
export const SENSEVOICE_FFT_SIZE = 512 as const;
export const SENSEVOICE_NUM_MELS = 80 as const;
export const SENSEVOICE_MEL_LOW_FREQ = 20 as const;
export const SENSEVOICE_MEL_HIGH_FREQ = 8000 as const;
export const SENSEVOICE_PREEMPHASIS = 0.97 as const;
export const SENSEVOICE_PCM_SCALE = 32768.0 as const;
export const SENSEVOICE_LFR_M = 7 as const;
export const SENSEVOICE_LFR_N = 6 as const;
export const SENSEVOICE_FEATURE_DIM = SENSEVOICE_NUM_MELS * SENSEVOICE_LFR_M;
export const SENSEVOICE_LFR_FRAME_MS = 60 as const;

const LOG_ENERGY_FLOOR = 1.1920928955078125e-7;
const NUM_FFT_BINS = SENSEVOICE_FFT_SIZE / 2 + 1;

export interface SenseVoiceCmvn {
  readonly addShift: Float32Array;
  readonly rescale: Float32Array;
  readonly dim: number;
}

export interface SenseVoiceFeatures {
  readonly data: Float32Array;
  readonly numFrames: number;
  readonly featDim: number;
}

interface SparseMelFilter {
  readonly startBin: number;
  readonly weights: Float32Array;
}

interface FrontendTables {
  readonly hamming: Float32Array;
  readonly melFilters: readonly SparseMelFilter[];
  readonly bitRev: Uint16Array;
  readonly cosTable: Float64Array;
  readonly sinTable: Float64Array;
}

function hzToMel(f: number): number {
  return 1127 * Math.log(1 + f / 700);
}

let cachedTables: FrontendTables | null = null;

function getFrontendTables(): FrontendTables {
  if (cachedTables) return cachedTables;

  const hamming = new Float32Array(SENSEVOICE_FRAME_LENGTH_SAMPLES);
  for (let i = 0; i < SENSEVOICE_FRAME_LENGTH_SAMPLES; i += 1) {
    hamming[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (SENSEVOICE_FRAME_LENGTH_SAMPLES - 1));
  }

  const melLow = hzToMel(SENSEVOICE_MEL_LOW_FREQ);
  const melDelta = (hzToMel(SENSEVOICE_MEL_HIGH_FREQ) - melLow) / (SENSEVOICE_NUM_MELS + 1);
  const binMels = new Float64Array(NUM_FFT_BINS);
  for (let k = 0; k < NUM_FFT_BINS; k += 1) {
    binMels[k] = hzToMel((k * SENSEVOICE_SAMPLE_RATE) / SENSEVOICE_FFT_SIZE);
  }
  const melFilters: SparseMelFilter[] = [];
  for (let m = 0; m < SENSEVOICE_NUM_MELS; m += 1) {
    const lo = melLow + m * melDelta;
    const mid = lo + melDelta;
    const hi = mid + melDelta;
    let startBin = -1;
    const weights: number[] = [];
    for (let k = 0; k < NUM_FFT_BINS; k += 1) {
      const mel = binMels[k] ?? 0;
      const w = Math.max(0, Math.min((mel - lo) / melDelta, (hi - mel) / melDelta));
      if (w > 0) {
        if (startBin < 0) startBin = k;
        weights.push(w);
      } else if (startBin >= 0) {
        break;
      }
    }
    melFilters.push({
      startBin: startBin < 0 ? 0 : startBin,
      weights: Float32Array.from(weights)
    });
  }

  const n = SENSEVOICE_FFT_SIZE;
  const bits = 9;
  const bitRev = new Uint16Array(n);
  for (let i = 0; i < n; i += 1) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b += 1) {
      r = (r << 1) | (x & 1);
      x >>>= 1;
    }
    bitRev[i] = r;
  }
  const half = n >> 1;
  const cosTable = new Float64Array(half);
  const sinTable = new Float64Array(half);
  for (let i = 0; i < half; i += 1) {
    const a = (-2 * Math.PI * i) / n;
    cosTable[i] = Math.cos(a);
    sinTable[i] = Math.sin(a);
  }

  cachedTables = { hamming, melFilters, bitRev, cosTable, sinTable };
  return cachedTables;
}

function computeFftInPlace(re: Float64Array, im: Float64Array, t: FrontendTables): void {
  const n = re.length;
  for (let i = 0; i < n; i += 1) {
    const j = t.bitRev[i] ?? 0;
    if (i < j) {
      const tr = re[i] ?? 0;
      const ti = im[i] ?? 0;
      re[i] = re[j] ?? 0;
      im[i] = im[j] ?? 0;
      re[j] = tr;
      im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < half; j += 1) {
        const k = j * step;
        const wr = t.cosTable[k] ?? 1;
        const wi = t.sinTable[k] ?? 0;
        const e = i + j;
        const o = e + half;
        const or = re[o] ?? 0;
        const oi = im[o] ?? 0;
        const xr = or * wr - oi * wi;
        const xi = or * wi + oi * wr;
        const er = re[e] ?? 0;
        const ei = im[e] ?? 0;
        re[o] = er - xr;
        im[o] = ei - xi;
        re[e] = er + xr;
        im[e] = ei + xi;
      }
    }
  }
}

function parseVectorAfterTag(text: string, tag: string): Float32Array {
  const tagIdx = text.indexOf(tag);
  const openIdx = tagIdx >= 0 ? text.indexOf("[", tagIdx + tag.length) : -1;
  const closeIdx = openIdx >= 0 ? text.indexOf("]", openIdx + 1) : -1;
  const body = closeIdx > openIdx ? text.slice(openIdx + 1, closeIdx).trim() : "";
  if (!body) {
    throw new Error(`am.mvn 缺少 ${tag}`);
  }
  const tokens = body.split(/\s+/);
  const values = new Float32Array(tokens.length);
  for (let i = 0; i < tokens.length; i += 1) {
    const num = Number(tokens[i]);
    if (!Number.isFinite(num)) {
      throw new Error(`am.mvn ${tag} 数值非法`);
    }
    values[i] = num;
  }
  return values;
}

export function parseSenseVoiceAmMvn(mvnText: string): SenseVoiceCmvn {
  const addShift = parseVectorAfterTag(mvnText, "<AddShift>");
  const rescale = parseVectorAfterTag(mvnText, "<Rescale>");
  if (addShift.length !== rescale.length || addShift.length !== SENSEVOICE_FEATURE_DIM) {
    throw new Error(`am.mvn 维度异常（${addShift.length}/${rescale.length}）`);
  }
  return { addShift, rescale, dim: addShift.length };
}

export function computeLogMelFbank(pcm16k: Float32Array): {
  data: Float32Array;
  numFrames: number;
  numMels: number;
} {
  if (pcm16k.length < SENSEVOICE_FRAME_LENGTH_SAMPLES) {
    return { data: new Float32Array(0), numFrames: 0, numMels: SENSEVOICE_NUM_MELS };
  }
  const numFrames =
    1 + Math.floor((pcm16k.length - SENSEVOICE_FRAME_LENGTH_SAMPLES) / SENSEVOICE_FRAME_SHIFT_SAMPLES);
  const tables = getFrontendTables();
  const out = new Float32Array(numFrames * SENSEVOICE_NUM_MELS);
  const frameBuf = new Float64Array(SENSEVOICE_FRAME_LENGTH_SAMPLES);
  const fftRe = new Float64Array(SENSEVOICE_FFT_SIZE);
  const fftIm = new Float64Array(SENSEVOICE_FFT_SIZE);
  const power = new Float64Array(NUM_FFT_BINS);

  for (let f = 0; f < numFrames; f += 1) {
    const base = f * SENSEVOICE_FRAME_SHIFT_SAMPLES;
    let sum = 0;
    for (let i = 0; i < SENSEVOICE_FRAME_LENGTH_SAMPLES; i += 1) {
      const s = (pcm16k[base + i] ?? 0) * SENSEVOICE_PCM_SCALE;
      frameBuf[i] = s;
      sum += s;
    }
    const mean = sum / SENSEVOICE_FRAME_LENGTH_SAMPLES;
    for (let i = 0; i < SENSEVOICE_FRAME_LENGTH_SAMPLES; i += 1) {
      frameBuf[i] = (frameBuf[i] ?? 0) - mean;
    }
    for (let i = SENSEVOICE_FRAME_LENGTH_SAMPLES - 1; i >= 1; i -= 1) {
      frameBuf[i] = (frameBuf[i] ?? 0) - SENSEVOICE_PREEMPHASIS * (frameBuf[i - 1] ?? 0);
    }
    frameBuf[0] = (frameBuf[0] ?? 0) * (1 - SENSEVOICE_PREEMPHASIS);

    fftRe.fill(0);
    fftIm.fill(0);
    for (let i = 0; i < SENSEVOICE_FRAME_LENGTH_SAMPLES; i += 1) {
      fftRe[i] = (frameBuf[i] ?? 0) * (tables.hamming[i] ?? 0);
    }
    computeFftInPlace(fftRe, fftIm, tables);

    for (let k = 0; k < NUM_FFT_BINS; k += 1) {
      const r = fftRe[k] ?? 0;
      const im = fftIm[k] ?? 0;
      power[k] = r * r + im * im;
    }

    const rowOffset = f * SENSEVOICE_NUM_MELS;
    for (let m = 0; m < SENSEVOICE_NUM_MELS; m += 1) {
      const filter = tables.melFilters[m];
      let energy = 0;
      if (filter) {
        const w = filter.weights;
        for (let j = 0; j < w.length; j += 1) {
          energy += (power[filter.startBin + j] ?? 0) * (w[j] ?? 0);
        }
      }
      out[rowOffset + m] = Math.log(Math.max(energy, LOG_ENERGY_FLOOR));
    }
  }

  return { data: out, numFrames, numMels: SENSEVOICE_NUM_MELS };
}

export function applyLfr(
  fbank: Float32Array,
  numFrames: number,
  numMels: number = SENSEVOICE_NUM_MELS,
  lfrM: number = SENSEVOICE_LFR_M,
  lfrN: number = SENSEVOICE_LFR_N
): SenseVoiceFeatures {
  const featDim = numMels * lfrM;
  if (numFrames <= 0) {
    return { data: new Float32Array(0), numFrames: 0, featDim };
  }
  const outFrames = Math.ceil(numFrames / lfrN);
  const leftPad = Math.floor((lfrM - 1) / 2);
  const out = new Float32Array(outFrames * featDim);
  for (let i = 0; i < outFrames; i += 1) {
    const dstBase = i * featDim;
    for (let j = 0; j < lfrM; j += 1) {
      const raw = i * lfrN + j - leftPad;
      const src = raw < 0 ? 0 : raw >= numFrames ? numFrames - 1 : raw;
      out.set(fbank.subarray(src * numMels, (src + 1) * numMels), dstBase + j * numMels);
    }
  }
  return { data: out, numFrames: outFrames, featDim };
}

export function applyCmvnInPlace(
  features: Float32Array,
  numFrames: number,
  cmvn: SenseVoiceCmvn
): Float32Array {
  const { dim, addShift, rescale } = cmvn;
  for (let t = 0; t < numFrames; t += 1) {
    const base = t * dim;
    for (let d = 0; d < dim; d += 1) {
      features[base + d] = ((features[base + d] ?? 0) + (addShift[d] ?? 0)) * (rescale[d] ?? 1);
    }
  }
  return features;
}

export function extractSenseVoiceFeatures(
  pcm16k: Float32Array,
  cmvn?: SenseVoiceCmvn | null
): SenseVoiceFeatures {
  const fbank = computeLogMelFbank(pcm16k);
  if (fbank.numFrames === 0) {
    return { data: new Float32Array(0), numFrames: 0, featDim: SENSEVOICE_FEATURE_DIM };
  }
  const lfr = applyLfr(fbank.data, fbank.numFrames, fbank.numMels);
  if (cmvn) {
    applyCmvnInPlace(lfr.data, lfr.numFrames, cmvn);
  }
  return lfr;
}
