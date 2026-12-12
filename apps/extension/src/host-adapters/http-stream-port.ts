import type {
  HttpCredentialsMode,
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "@biliscript/core/ports/http-stream";
import {
  createBrowserHttpStreamPort,
  type BrowserHttpStreamPortOptions
} from "../shared/browser-http-stream.js";

export interface ExtensionHttpStreamPortOptions extends BrowserHttpStreamPortOptions {
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  readonly defaultCredentials?: HttpCredentialsMode;
  readonly defaultTimeoutMs?: number;
  readonly beforeRequest?: (
    request: HttpStreamRequest
  ) => HttpStreamRequest | void | Promise<HttpStreamRequest | void>;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error("请求已中止");
  error.name = "AbortError";
  return error;
}

function createTimeoutError(timeoutMs: number): Error {
  const error = new Error(`请求超时（${timeoutMs}ms）`);
  error.name = "TimeoutError";
  return error;
}

function mergeRequestHeaders(
  defaultHeaders: Readonly<Record<string, string>> | undefined,
  requestHeaders: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, string>> | undefined {
  if (!defaultHeaders && !requestHeaders) {
    return undefined;
  }
  if (!defaultHeaders) {
    return requestHeaders;
  }
  if (!requestHeaders) {
    return { ...defaultHeaders };
  }
  const merged: Record<string, string> = {};
  const overrideLowerKeys = new Set(
    Object.keys(requestHeaders).map((key) => key.toLowerCase())
  );
  for (const [key, value] of Object.entries(defaultHeaders)) {
    if (!overrideLowerKeys.has(key.toLowerCase())) {
      merged[key] = value;
    }
  }
  for (const [key, value] of Object.entries(requestHeaders)) {
    merged[key] = value;
  }
  return merged;
}

function normalizeTimeoutMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

interface WrapResponseCleanupOptions {
  readonly cleanup: () => void;
  readonly signal: AbortSignal;
  readonly getAbortError: () => Error;
}

function raceWithTimeoutSignal<T>(
  work: Promise<T>,
  signal: AbortSignal,
  getAbortError: () => Error
): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(getAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      work.catch(() => {});
      reject(getAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? getAbortError() : error);
      }
    );
  });
}

function wrapResponseCleanup(
  response: HttpStreamResponse,
  options: WrapResponseCleanupOptions
): HttpStreamResponse {
  const { cleanup, signal, getAbortError } = options;
  let cleaned = false;
  const finish = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    cleanup();
  };

  const stream: AsyncIterable<Uint8Array> = {
    async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      if (signal.aborted) {
        finish();
        throw getAbortError();
      }
      const iterator = response.stream[Symbol.asyncIterator]();
      let completed = false;
      try {
        while (true) {
          const step = await raceWithTimeoutSignal(iterator.next(), signal, getAbortError);
          if (step.done) {
            if (signal.aborted) {
              throw getAbortError();
            }
            completed = true;
            break;
          }
          yield step.value;
        }
      } finally {
        if (!completed) {
          if (signal.aborted) {
            void response.cancel(getAbortError()).catch(() => {});
          } else if (typeof iterator.return === "function") {
            try {
              await iterator.return();
            } catch {
            }
          }
        }
        finish();
      }
    }
  };

  return {
    status: response.status,
    ok: response.ok,
    url: response.url,
    headers: response.headers,
    stream,
    async text(): Promise<string> {
      if (signal.aborted) {
        finish();
        throw getAbortError();
      }
      try {
        return await raceWithTimeoutSignal(response.text(), signal, getAbortError);
      } finally {
        finish();
      }
    },
    async json(): Promise<unknown> {
      if (signal.aborted) {
        finish();
        throw getAbortError();
      }
      try {
        return await raceWithTimeoutSignal(response.json(), signal, getAbortError);
      } finally {
        finish();
      }
    },
    async bytes(): Promise<Uint8Array> {
      if (signal.aborted) {
        finish();
        throw getAbortError();
      }
      try {
        return await raceWithTimeoutSignal(response.bytes(), signal, getAbortError);
      } finally {
        finish();
      }
    },
    async cancel(reason?: unknown): Promise<void> {
      try {
        await response.cancel(reason);
      } finally {
        finish();
      }
    }
  };
}

export function createExtensionHttpStreamPort(
  options: ExtensionHttpStreamPortOptions = {}
): HttpStreamPort {
  const basePort = createBrowserHttpStreamPort({
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.supportsStreaming !== undefined
      ? { supportsStreaming: options.supportsStreaming }
      : {}),
    ...(options.cache !== undefined ? { cache: options.cache } : {}),
    ...(options.referrerPolicy !== undefined ? { referrerPolicy: options.referrerPolicy } : {}),
    ...(options.useHeadersObject !== undefined
      ? { useHeadersObject: options.useHeadersObject }
      : {})
  });

  const defaultTimeoutMs = normalizeTimeoutMs(options.defaultTimeoutMs);

  return {
    supportsStreaming: basePort.supportsStreaming,
    async request(rawRequest: HttpStreamRequest): Promise<HttpStreamResponse> {
      const prepared = options.beforeRequest
        ? (await options.beforeRequest(rawRequest)) ?? rawRequest
        : rawRequest;
      const url = typeof prepared.url === "string" ? prepared.url.trim() : "";
      if (!url) {
        throw new Error("请求 URL 不能为空");
      }
      if (prepared.signal?.aborted) {
        throw createAbortError(prepared.signal);
      }

      const headers = mergeRequestHeaders(options.defaultHeaders, prepared.headers);
      const credentials = prepared.credentials ?? options.defaultCredentials;
      const effectiveTimeoutMs = normalizeTimeoutMs(prepared.timeoutMs) ?? defaultTimeoutMs;

      const baseRequest: HttpStreamRequest = {
        url,
        ...(prepared.method !== undefined ? { method: prepared.method } : {}),
        ...(headers !== undefined ? { headers } : {}),
        ...(prepared.body !== undefined ? { body: prepared.body } : {}),
        ...(credentials !== undefined ? { credentials } : {}),
        ...(prepared.referrer !== undefined ? { referrer: prepared.referrer } : {})
      };

      if (effectiveTimeoutMs === undefined) {
        return basePort.request({
          ...baseRequest,
          ...(prepared.signal !== undefined ? { signal: prepared.signal } : {})
        });
      }

      const controller = new AbortController();
      let timedOut = false;
      const timeoutError = createTimeoutError(effectiveTimeoutMs);
      const callerSignal = prepared.signal;
      const onCallerAbort = (): void => {
        if (!controller.signal.aborted) {
          controller.abort(createAbortError(callerSignal));
        }
      };

      if (callerSignal) {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }

      const timer = setTimeout(() => {
        timedOut = true;
        if (!controller.signal.aborted) {
          controller.abort(timeoutError);
        }
      }, effectiveTimeoutMs);

      const detachCallerSignal = (): void => {
        if (callerSignal) {
          callerSignal.removeEventListener("abort", onCallerAbort);
        }
      };

      const cleanup = (): void => {
        clearTimeout(timer);
        detachCallerSignal();
      };

      const getAbortError = (): Error =>
        timedOut ? timeoutError : createAbortError(callerSignal);

      const normalizedMethod = (baseRequest.method ?? "GET").toUpperCase();
      try {
        const response = await basePort.request({
          ...baseRequest,
          signal: controller.signal
        });
        if (normalizedMethod === "HEAD" || response.status === 204 || response.status === 304) {
          cleanup();
          return response;
        }
        return wrapResponseCleanup(response, {
          cleanup,
          signal: controller.signal,
          getAbortError
        });
      } catch (error) {
        cleanup();
        if (timedOut) {
          throw timeoutError;
        }
        throw error;
      }
    }
  };
}
