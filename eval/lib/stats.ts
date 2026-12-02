export interface RunStats {
  samples: number[];
  mean: number | null;
  median: number | null;
  successCount: number;
  failCount: number;
}

export function summarizeRun(values: Array<number | null>): RunStats {
  const samples = values.filter((v): v is number => v !== null);

  return {
    samples,
    mean: samples.length > 0 ? samples.reduce((sum, v) => sum + v, 0) / samples.length : null,
    median: medianOf(samples),
    successCount: samples.length,
    failCount: values.length - samples.length
  };
}

function medianOf(samples: number[]): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  if (upper === undefined) return null;
  if (sorted.length % 2 === 1) return upper;
  const lower = sorted[mid - 1];
  return lower === undefined ? upper : (lower + upper) / 2;
}
