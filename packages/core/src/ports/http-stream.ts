export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export type HttpRequestBody = string | Uint8Array;

export type HttpCredentialsMode = "omit" | "include";

export interface HttpStreamRequest {
  readonly url: string;
  readonly method?: HttpMethod;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: HttpRequestBody;
  readonly credentials?: HttpCredentialsMode;
  readonly redirect?: "error";
  readonly referrer?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface HttpStreamResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly stream: AsyncIterable<Uint8Array>;
  text(): Promise<string>;
  json(): Promise<unknown>;
  bytes(): Promise<Uint8Array>;
  cancel(reason?: unknown): Promise<void>;
}

export interface HttpStreamPort {
  readonly supportsStreaming: boolean;
  request(request: HttpStreamRequest): Promise<HttpStreamResponse>;
}
