export function createAbortError(message = "已停止生成", signal?: AbortSignal | null): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function waitWithAbort(
  ms: number,
  signal: AbortSignal | null | undefined,
  error: () => Error = createAbortError
): Promise<void> {
  if (ms <= 0 && !signal?.aborted) return Promise.resolve();
  return waitForTimer(ms, signal, error);
}

export function waitForTimer(
  ms: number,
  signal: AbortSignal | null | undefined,
  error: () => Error = createAbortError
): Promise<void> {
  if (signal?.aborted) return Promise.reject(error());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(error());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
