import { isAbortedMarkerError } from "../shared/error-helpers.js";
import { isOverflowError } from "./output-budget.js";

export const DEFAULT_MAP_CONCURRENCY = 3;
export const MAX_MAP_RETRIES = 2;

interface RunMapBoundedOptions<T, R> {
  items: T[];
  worker: (item: T, index: number) => Promise<R>;
  concurrency?: number;
  signal?: AbortSignal | null;
  onItemDone?: (result: R, index: number) => void;
}

interface RunCachedMapOptions<T, R> {
  items: T[];
  loadCached: (item: T, index: number) => Promise<R | null | undefined> | R | null | undefined;
  run: (item: T, index: number) => Promise<R>;
  concurrency?: number;
  signal?: AbortSignal | null;
  onItemDone?: (result: R, index: number) => void;
}

export async function runCachedMap<T, R>({
  items,
  loadCached,
  run,
  concurrency,
  signal,
  onItemDone
}: RunCachedMapOptions<T, R>): Promise<R[]> {
  const worker = async (item: T, index: number): Promise<R> => {
    const cached = await loadCached(item, index);
    if (cached !== null && cached !== undefined) {
      return cached;
    }
    return await run(item, index);
  };
  return await runMapBounded({
    items,
    worker,
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(onItemDone !== undefined ? { onItemDone } : {})
  });
}

export async function runMapBounded<T, R>({
  items,
  worker,
  concurrency = DEFAULT_MAP_CONCURRENCY,
  signal,
  onItemDone
}: RunMapBoundedOptions<T, R>): Promise<R[]> {
  const list = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Math.floor(Number(concurrency)) || 1);
  const results = new Array<R | undefined>(list.length);
  const queue = list.map((item, index) => ({ item, index }));
  let inFlight = 0;
  let finished = false;

  return await new Promise((resolve, reject) => {
    const settle = (error?: unknown) => {
      if (finished) return;
      finished = true;
      if (error) reject(error);
      else resolve(results as R[]);
    };

    const pump = () => {
      while (!finished && !signal?.aborted && inFlight < limit && queue.length > 0) {
        const entry = queue.shift();
        if (!entry) break;
        inFlight += 1;
        runItem(entry.item, entry.index);
      }
      if (!finished && (signal?.aborted || queue.length === 0) && inFlight === 0) {
        settle(null);
      }
    };

    const runItem = async (item: T, index: number) => {
      let lastError: unknown = null;
      for (let attempt = 0; attempt <= MAX_MAP_RETRIES; attempt++) {
        try {
          const result = await worker(item, index);
          results[index] = result;
          try {
            if (!finished) onItemDone?.(result, index);
          } catch (e) {
            inFlight -= 1;
            settle(e);
            return;
          }
          inFlight -= 1;
          pump();
          return;
        } catch (e) {
          if (isAbortedMarkerError(e) || isOverflowError(e)) {
            inFlight -= 1;
            settle(e);
            return;
          }
          lastError = e;
          if (attempt >= MAX_MAP_RETRIES || signal?.aborted) {
            inFlight -= 1;
            settle(lastError);
            return;
          }
        }
      }
    };

    pump();
  });
}
