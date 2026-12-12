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

function wrapResponseCleanup(
  response: HttpStreamResponse,
  cleanup: () => void
): HttpStreamResponse {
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
      try {
        for await (const chunk of response.stream) {
          yield chunk;
        }
      } finally {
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
      try {
        return await response.text();
      } finally {
        finish();
      }
    },
    async json(): Promise<unknown> {
      try {
        return await response.json();
      } finally {
        finish();
      }
    },
    async bytes(): Promise<Uint8Array> {
      try {
        return await response.bytes();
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

      try {
        const response = await basePort.request({
          ...baseRequest,
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!callerSignal) {
          return response;
        }
        return wrapResponseCleanup(response, detachCallerSignal);
      } catch (error) {
        clearTimeout(timer);
        detachCallerSignal();
        if (timedOut) {
          throw timeoutError;
        }
        throw error;
      }
    }
  };
}
