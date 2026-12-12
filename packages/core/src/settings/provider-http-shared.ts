export type ProviderStreamReadResult<T = Uint8Array> =
  | { done: false; value: T }
  | { done: true; value?: T | undefined };

export interface ProviderHttpStreamReader {
  read(): Promise<ProviderStreamReadResult<Uint8Array>>;
  cancel(reason?: unknown): Promise<void>;
  releaseLock(): void;
}

export interface ProviderHttpStreamBody {
  readonly locked: boolean;
  getReader(): ProviderHttpStreamReader;
  cancel(reason?: unknown): Promise<void>;
}

export interface ProviderHttpResponseLike {
  readonly status: number;
  readonly ok: boolean;
  readonly body: ProviderHttpStreamBody | null;
  readonly bodyUsed: boolean;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type ProviderRequestInput = string | URL | { readonly url?: string | undefined };
export type ProviderTransportInput = string | URL;

export type ProviderHeadersInput =
  | Iterable<readonly [string, string]>
  | Readonly<Record<string, string>>
  | { forEach(callback: (value: string, key: string) => void): void };

export interface ProviderRequestInit {
  method?: string | undefined;
  headers?: ProviderHeadersInput | undefined;
  body?: unknown;
  signal?: AbortSignal | null | undefined;
}

export interface ProviderTransportInit {
  method?: string;
  headers?: Record<string, string> | [string, string][];
  body?: string | null;
  signal?: AbortSignal | null;
}

export interface ProviderFetchInit {
  method: string;
  headers?: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export interface ProviderTransport<
  TResponse extends ProviderHttpResponseLike = ProviderHttpResponseLike,
  TInput = ProviderTransportInput,
  TInit = ProviderTransportInit
> {
  (input: TInput, init?: TInit): Promise<TResponse>;
  readonly supportsStreaming?: boolean;
}

export type ProviderStreamTransport = ProviderTransport<ProviderHttpResponseLike>;

export interface ProviderRequestPayload {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string | undefined;
}

export interface ProviderFetchInitInput {
  method?: string | undefined;
  headers?: Record<string, string> | undefined;
  body?: string | null | undefined;
}

export type MessageErrorEnvelope = { ok: false; error: string };

export function extractRequestUrl(input: ProviderRequestInput): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
}

function appendNormalizedHeader(target: Record<string, string>, rawKey: string, rawValue: string): void {
  const key = String(rawKey || "").trim().toLowerCase();
  if (!key) {
    return;
  }
  const value = String(rawValue ?? "").trim();
  target[key] = Object.prototype.hasOwnProperty.call(target, key) ? `${target[key]}, ${value}` : value;
}

function hasHeaderForEach(
  headers: ProviderHeadersInput
): headers is { forEach(callback: (value: string, key: string) => void): void } {
  return "forEach" in headers && typeof headers.forEach === "function";
}

function isHeaderIterable(
  headers: ProviderHeadersInput
): headers is Iterable<readonly [string, string]> {
  return Symbol.iterator in headers && typeof headers[Symbol.iterator] === "function";
}

export function normalizeRequestHeaders(headers?: ProviderHeadersInput): Record<string, string> {
  const normalized: Record<string, string> = {};
  if (!headers) {
    return normalized;
  }
  if (hasHeaderForEach(headers) && !Array.isArray(headers)) {
    headers.forEach((value, key) => {
      appendNormalizedHeader(normalized, key, value);
    });
    return normalized;
  }
  if (isHeaderIterable(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) {
        appendNormalizedHeader(normalized, pair[0], pair[1]);
      }
    }
    return normalized;
  }
  for (const [key, value] of Object.entries(headers)) {
    appendNormalizedHeader(normalized, key, String(value));
  }
  return normalized;
}

export function isRequestAborted(signal?: AbortSignal | null): boolean {
  return signal?.aborted === true;
}

export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (error && typeof error === "object" && "message" in error && error.message) {
    return String(error.message);
  }
  return String(error);
}

export function withOkResponse<R>(
  task: Promise<R>,
  sendResponse: (response: R | MessageErrorEnvelope) => void,
  toError: (error: unknown) => string = errorText
): void {
  void (async () => {
    try {
      const payload = await task;
      sendResponse(payload);
    } catch (error) {
      sendResponse({ ok: false, error: toError(error) });
    }
  })();
}

export function normalizeResponseStatus(status: unknown): number {
  return Number(status) || 200;
}

export function makeAbortError(): Error {
  const error = new Error("请求已中止");
  error.name = "AbortError";
  return error;
}

export function resolveRequestTarget(url: unknown, isValidTarget: (target: string) => unknown): string | null {
  const target = String(url || "").trim();
  return isValidTarget(target) ? target : null;
}

export function buildProviderFetchInit(input: ProviderFetchInitInput, signal: AbortSignal): ProviderFetchInit {
  return {
    method: String(input.method || "GET"),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.body != null ? { body: input.body } : {}),
    signal
  };
}

export function buildProviderRequestPayload(
  input: ProviderRequestInput,
  init?: ProviderRequestInit
): ProviderRequestPayload {
  return {
    url: extractRequestUrl(input),
    method: String(init?.method || "GET"),
    headers: normalizeRequestHeaders(init?.headers),
    body: typeof init?.body === "string" ? init.body : undefined
  };
}
