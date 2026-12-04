import { isAbortedMarkerError, isAbortNamedError, makeAbortedError } from "../shared/error-helpers.js";
import { isHostPermissionGateError } from "../core/host-permissions.js";
import { isOverflowError } from "./output-budget.js";

export const DEFAULT_MAP_CONCURRENCY = 3;
export const MAX_MAP_RETRIES = 2;

const AUTH_HTTP_STATUS_RE = /\bHTTP\s*(?:401|403)\b/i;

export function isAuthHttpError(error: unknown): boolean {
  if (error && typeof error === "object") {
    if ("status" in error) {
      const status = Number((error as { status?: unknown }).status);
      if (status === 401 || status === 403) {
        return true;
      }
    }
    if ("statusCode" in error) {
      const statusCode = Number((error as { statusCode?: unknown }).statusCode);
      if (statusCode === 401 || statusCode === 403) {
        return true;
      }
    }
  }
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error && typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : typeof error === "string"
          ? error
          : "";
  return AUTH_HTTP_STATUS_RE.test(message);
}

export function isFatalMapError(error: unknown): boolean {
  return (
    isAbortedMarkerError(error) ||
    isAbortNamedError(error) ||
    isOverflowError(error) ||
    isHostPermissionGateError(error) ||
    isAuthHttpError(error)
  );
}

export type MapItemOutcome<R> =
  | { ok: true; value: R; index: number }
  | { ok: false; error: unknown; index: number };

interface RunMapBoundedBaseOptions<R> {
  concurrency?: number;
  signal?: AbortSignal | null;
  onItemDone?: (result: R, index: number) => void;
}

interface RunMapBoundedStrictOptions<T, R> extends RunMapBoundedBaseOptions<R> {
  items: T[];
  worker: (item: T, index: number) => Promise<R>;
  allowPartialFailure?: false;
  onItemError?: never;
}

interface RunMapBoundedPartialOptions<T, R> extends RunMapBoundedBaseOptions<R> {
  items: T[];
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>;
  allowPartialFailure: true;
  onItemError?: (error: unknown, index: number) => void;
}

type RunMapBoundedOptions<T, R> =
  | RunMapBoundedStrictOptions<T, R>
  | RunMapBoundedPartialOptions<T, R>;

interface RunCachedMapStrictOptions<T, R> extends RunMapBoundedBaseOptions<R> {
  items: T[];
  loadCached: (item: T, index: number) => Promise<R | null | undefined> | R | null | undefined;
  run: (item: T, index: number) => Promise<R>;
  allowPartialFailure?: false;
  onItemError?: never;
}

interface RunCachedMapPartialOptions<T, R> extends RunMapBoundedBaseOptions<R> {
  items: T[];
  loadCached: (item: T, index: number) => Promise<R | null | undefined> | R | null | undefined;
  run: (item: T, index: number, signal: AbortSignal) => Promise<R>;
  allowPartialFailure: true;
  onItemError?: (error: unknown, index: number) => void;
}

type RunCachedMapOptions<T, R> =
  | RunCachedMapStrictOptions<T, R>
  | RunCachedMapPartialOptions<T, R>;

export async function runCachedMap<T, R>(options: RunCachedMapStrictOptions<T, R>): Promise<R[]>;
export async function runCachedMap<T, R>(options: RunCachedMapPartialOptions<T, R>): Promise<Array<MapItemOutcome<R>>>;
export async function runCachedMap<T, R>(
  options: RunCachedMapOptions<T, R>
): Promise<R[] | Array<MapItemOutcome<R>>> {
  const { items, loadCached, concurrency, signal, onItemDone } = options;
  if (options.allowPartialFailure) {
    const worker = async (item: T, index: number, poolSignal: AbortSignal): Promise<R> => {
      const cached = await loadCached(item, index);
      if (cached !== null && cached !== undefined) {
        return cached;
      }
      return await options.run(item, index, poolSignal);
    };
    return await runMapBounded({
      items,
      worker,
      allowPartialFailure: true,
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(onItemDone !== undefined ? { onItemDone } : {}),
      ...(options.onItemError !== undefined ? { onItemError: options.onItemError } : {})
    });
  }

  const worker = async (item: T, index: number): Promise<R> => {
    const cached = await loadCached(item, index);
    if (cached !== null && cached !== undefined) {
      return cached;
    }
    return await options.run(item, index);
  };
  return await runMapBounded({
    items,
    worker,
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(onItemDone !== undefined ? { onItemDone } : {})
  });
}

export async function runMapBounded<T, R>(options: RunMapBoundedStrictOptions<T, R>): Promise<R[]>;
export async function runMapBounded<T, R>(options: RunMapBoundedPartialOptions<T, R>): Promise<Array<MapItemOutcome<R>>>;
export async function runMapBounded<T, R>(
  options: RunMapBoundedOptions<T, R>
): Promise<R[] | Array<MapItemOutcome<R>>> {
  const {
    items,
    worker,
    concurrency = DEFAULT_MAP_CONCURRENCY,
    signal,
    onItemDone
  } = options;
  const allowPartialFailure = options.allowPartialFailure === true;
  const onItemError = allowPartialFailure ? options.onItemError : undefined;

  const list = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Math.floor(Number(concurrency)) || 1);
  const results = new Array<R | undefined>(list.length);
  const outcomes = new Array<MapItemOutcome<R> | undefined>(list.length);
  const queue = list.map((item, index) => ({ item, index }));
  let inFlight = 0;
  let finished = false;

  const internalController = new AbortController();
  let onExternalAbort: (() => void) | null = null;
  if (signal) {
    if (signal.aborted) {
      internalController.abort();
    } else {
      onExternalAbort = () => {
        internalController.abort();
      };
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return await new Promise((resolve, reject) => {
    const settle = (error?: unknown) => {
      if (finished) return;
      finished = true;
      queue.length = 0;
      if (signal && onExternalAbort) {
        signal.removeEventListener("abort", onExternalAbort);
        onExternalAbort = null;
      }
      if (error) {
        if (!internalController.signal.aborted) {
          internalController.abort();
        }
        reject(error);
      } else if (allowPartialFailure) {
        resolve(outcomes as Array<MapItemOutcome<R>>);
      } else {
        resolve(results as R[]);
      }
    };

    const pump = () => {
      while (!finished && !signal?.aborted && !internalController.signal.aborted && inFlight < limit && queue.length > 0) {
        const entry = queue.shift();
        if (!entry) break;
        inFlight += 1;
        void runItem(entry.item, entry.index);
      }
      if (!finished && (signal?.aborted || queue.length === 0) && inFlight === 0) {
        if (allowPartialFailure && signal?.aborted) {
          settle(makeAbortedError());
        } else {
          settle(null);
        }
      }
    };

    const runItem = async (item: T, index: number) => {
      let lastError: unknown = null;
      for (let attempt = 0; attempt <= MAX_MAP_RETRIES; attempt++) {
        if (finished || signal?.aborted || internalController.signal.aborted) {
          inFlight -= 1;
          pump();
          return;
        }
        try {
          const result = allowPartialFailure
            ? await (worker as (item: T, index: number, poolSignal: AbortSignal) => Promise<R>)(
                item,
                index,
                internalController.signal
              )
            : await (worker as (item: T, index: number) => Promise<R>)(item, index);
          if (finished) {
            inFlight -= 1;
            return;
          }
          if (allowPartialFailure) {
            outcomes[index] = { ok: true, value: result, index };
          } else {
            results[index] = result;
          }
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
          if (finished) {
            inFlight -= 1;
            return;
          }
          if (isFatalMapError(e) || signal?.aborted) {
            inFlight -= 1;
            settle(e);
            return;
          }
          lastError = e;
          if (attempt >= MAX_MAP_RETRIES) {
            if (allowPartialFailure) {
              outcomes[index] = { ok: false, error: lastError, index };
              try {
                if (!finished) onItemError?.(lastError, index);
              } catch (cbError) {
                inFlight -= 1;
                settle(cbError);
                return;
              }
              inFlight -= 1;
              pump();
              return;
            }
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
