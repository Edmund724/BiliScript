import type {
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "@biliscript/core/ports/http-stream";

export interface BrowserHttpStreamPortOptions {
  readonly fetchImpl?: typeof fetch;
  readonly supportsStreaming?: boolean;
  readonly cache?: RequestCache;
  readonly referrerPolicy?: ReferrerPolicy;
  readonly useHeadersObject?: boolean;
}

function normalizeResponseHeaders(headers: Headers | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) {
    return out;
  }
  if (typeof headers.forEach === "function") {
    headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  if (typeof headers.entries === "function") {
    for (const [key, value] of headers.entries()) {
      out[key.toLowerCase()] = value;
    }
  }
  return out;
}

function toFetchBody(body: HttpStreamRequest["body"]): BodyInit | undefined {
  if (body === undefined) {
    return undefined;
  }
  if (typeof body === "string") {
    return body;
  }
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  return copy;
}

function toFetchHeaders(
  headers: Readonly<Record<string, string>> | undefined,
  useHeadersObject: boolean
): HeadersInit | undefined {
  if (!headers) {
    return undefined;
  }
  const entries = Object.entries(headers);
  if (entries.length === 0) {
    return undefined;
  }
  if (useHeadersObject && typeof Headers === "function") {
    const out = new Headers();
    for (const [key, value] of entries) {
      out.set(key, value);
    }
    return out;
  }
  return { ...headers };
}

interface StreamReadControl {
  activeReader: ReadableStreamDefaultReader<Uint8Array> | null;
  activeReaderCancelled: boolean;
  cancelled: boolean;
  cancelReason: unknown;
}

function toAsyncChunkIterable(
  response: Response,
  control: StreamReadControl
): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      const body = response.body;
      if (body && typeof body.getReader === "function") {
        const reader = body.getReader();
        control.activeReader = reader;
        control.activeReaderCancelled = false;
        let completed = false;
        const cancelReaderQuietly = async (): Promise<void> => {
          if (control.activeReaderCancelled || typeof reader.cancel !== "function") {
            return;
          }
          control.activeReaderCancelled = true;
          try {
            await reader.cancel(control.cancelReason);
          } catch {
          }
        };
        try {
          if (control.cancelled) {
            await cancelReaderQuietly();
            return;
          }
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              completed = true;
              break;
            }
            if (value && value.byteLength > 0) {
              yield value;
            }
            if (control.cancelled) {
              break;
            }
          }
        } finally {
          const isStillActive = control.activeReader === reader;
          if (isStillActive) {
            control.activeReader = null;
          }
          if (!completed) {
            await cancelReaderQuietly();
          }
          if (isStillActive) {
            control.activeReaderCancelled = false;
          }
          try {
            reader.releaseLock();
          } catch {
          }
        }
        return;
      }
      if (control.cancelled) {
        return;
      }
      if (typeof response.arrayBuffer === "function") {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > 0) {
          yield bytes;
        }
      }
    }
  };
}

export function createBrowserHttpStreamPort(
  options: BrowserHttpStreamPortOptions = {}
): HttpStreamPort {
  const supportsStreaming = options.supportsStreaming ?? true;
  const useHeadersObject = options.useHeadersObject === true;

  return {
    supportsStreaming,
    async request(request: HttpStreamRequest): Promise<HttpStreamResponse> {
      const fetchFn = options.fetchImpl ?? globalThis.fetch;
      const init: RequestInit = {
        method: request.method ?? "GET"
      };
      if (request.credentials !== undefined) {
        init.credentials = request.credentials;
      }
      if (request.redirect) init.redirect = request.redirect;
      if (options.cache !== undefined) {
        init.cache = options.cache;
      }
      const headers = toFetchHeaders(request.headers, useHeadersObject);
      if (headers !== undefined) {
        init.headers = headers;
      }
      const body = toFetchBody(request.body);
      if (body !== undefined) {
        init.body = body;
      }
      if (request.referrer !== undefined) {
        init.referrer = request.referrer;
        if (options.referrerPolicy !== undefined) {
          init.referrerPolicy = options.referrerPolicy;
        }
      }
      if (request.signal !== undefined) {
        init.signal = request.signal;
      }

      const response = await fetchFn(request.url, init);
      const responseHeaders = normalizeResponseHeaders(response.headers);
      const control: StreamReadControl = {
        activeReader: null,
        activeReaderCancelled: false,
        cancelled: false,
        cancelReason: undefined
      };

      return {
        status: response.status,
        ok: response.ok,
        url: response.url || request.url,
        headers: responseHeaders,
        stream: toAsyncChunkIterable(response, control),
        text: () => response.text(),
        json: () => response.json(),
        async bytes(): Promise<Uint8Array> {
          if (typeof response.arrayBuffer === "function") {
            return new Uint8Array(await response.arrayBuffer());
          }
          const text = typeof response.text === "function" ? await response.text() : "";
          return new TextEncoder().encode(text);
        },
        async cancel(reason?: unknown): Promise<void> {
          control.cancelled = true;
          control.cancelReason = reason;
          const reader = control.activeReader;
          if (reader !== null) {
            if (!control.activeReaderCancelled && typeof reader.cancel === "function") {
              control.activeReaderCancelled = true;
              await reader.cancel(reason);
            }
            return;
          }
          if (
            response.body &&
            !response.body.locked &&
            typeof response.body.cancel === "function"
          ) {
            await response.body.cancel(reason);
          }
        }
      };
    }
  };
}

export const browserHttp = createBrowserHttpStreamPort();
