export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type Seconds = Brand<number, "Seconds">;
export type Milliseconds = Brand<number, "Milliseconds">;

export function isSeconds(value: unknown): value is Seconds {
  return typeof value === "number" && Number.isFinite(value);
}

export function isMilliseconds(value: unknown): value is Milliseconds {
  return typeof value === "number" && Number.isFinite(value);
}

export function parseSeconds(value: unknown): Seconds | null {
  return isSeconds(value) ? value : null;
}

export function parseMilliseconds(value: unknown): Milliseconds | null {
  return isMilliseconds(value) ? value : null;
}

export function secondsToMs(seconds: Seconds): Milliseconds {
  const ms = Math.round(seconds * 1000);
  if (!isMilliseconds(ms)) {
    throw new RangeError("seconds out of range");
  }
  return ms;
}

export function msToSeconds(milliseconds: Milliseconds): Seconds {
  const seconds = Math.round(milliseconds) / 1000;
  if (!isSeconds(seconds)) {
    throw new RangeError("milliseconds out of range");
  }
  return seconds;
}
