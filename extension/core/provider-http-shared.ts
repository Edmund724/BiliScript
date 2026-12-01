export interface ProviderHttpStreamReader {
  read(): Promise<ReadableStreamReadResult<Uint8Array>>;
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

export interface ProviderTransport<
  TResponse extends ProviderHttpResponseLike = Response
> {
  (input: RequestInfo | URL, init?: RequestInit): Promise<TResponse>;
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

export function extractRequestUrl(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
}

export function normalizeRequestHeaders(headers?: HeadersInit): Record<string, string> {
  const normalized: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    normalized[key] = value;
  });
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

export function buildProviderFetchInit(input: ProviderFetchInitInput, signal: AbortSignal): RequestInit {
  return {
    method: String(input.method || "GET"),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.body != null ? { body: input.body } : {}),
    signal
  };
}

export function buildProviderRequestPayload(input: RequestInfo | URL, init?: RequestInit): ProviderRequestPayload {
  return {
    url: extractRequestUrl(input),
    method: String(init?.method || "GET"),
    headers: normalizeRequestHeaders(init?.headers),
    body: typeof init?.body === "string" ? init.body : undefined
  };
}
