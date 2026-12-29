import type {
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "@biliscript/core/ports/http-stream";

type ResponseHead = Pick<HttpStreamResponse, "url" | "status" | "headers">;

export interface AndroidHttpPort extends HttpStreamPort {
  resolveShortLink(url: string, signal?: AbortSignal): Promise<URL>;
}

declare function __httpReserve(): string;
declare function __httpOpen(id: string, request: string, body: Uint8Array | null): Promise<string | null>;
declare function __httpLocalNotice(service: string): string;
declare function __httpRead(id: string): Promise<Uint8Array | null>;
declare function __httpCancel(id: string): void;

export class LocalNetworkFailure extends Error {
  notice(service: string) {
    return __httpLocalNotice(service);
  }
}

async function readBytes(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function request({
  signal, body, ...options
}: HttpStreamRequest & { shortLinksOnly?: boolean }): Promise<HttpStreamResponse> {
  signal?.throwIfAborted();
  const id = __httpReserve();
  let closed = false;
  let consumed = false;

  function close(): void {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", close);
    __httpCancel(id);
  }

  try {
    signal?.addEventListener("abort", close, { once: true });
    const payload = typeof body === "string" ? new TextEncoder().encode(body) : body?.slice();
    const raw = await __httpOpen(id, JSON.stringify(options), payload ?? null);
    signal?.throwIfAborted();
    if (raw === null) throw new LocalNetworkFailure("无法连接局域网服务，请检查网络。");
    const head: ResponseHead = JSON.parse(raw);
    const stream: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        if (consumed) throw new TypeError("响应正文已读取");
        consumed = true;
        try {
          signal?.throwIfAborted();
          while (!closed) {
            const chunk = await __httpRead(id);
            signal?.throwIfAborted();
            if (!chunk || closed) break;
            yield chunk;
            signal?.throwIfAborted();
          }
        } catch (error) {
          signal?.throwIfAborted();
          if (!closed) throw error;
        } finally {
          close();
        }
      }
    };
    const bytes = () => readBytes(stream);
    const text = async () => new TextDecoder().decode(await bytes());
    return {
      ...head,
      ok: head.status >= 200 && head.status < 300,
      stream,
      bytes,
      text,
      async json(): Promise<unknown> {
        const value = await text();
        try {
          return JSON.parse(value);
        } catch {
          throw new SyntaxError("响应正文不是有效的 JSON");
        }
      },
      async cancel() {
        close();
      }
    };
  } catch (error) {
    close();
    signal?.throwIfAborted();
    throw error;
  }
}

async function resolveShortLink(url: string, signal?: AbortSignal): Promise<URL> {
  const response = await request({ url, credentials: "omit", shortLinksOnly: true, ...(signal ? { signal } : {}) });
  try {
    const location = response.headers.location;
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) {
      throw new Error("B 站短链未返回目标地址，请检查链接。");
    }
    return new URL(location, response.url);
  } finally {
    await response.cancel();
  }
}

export function createHttpPort(): AndroidHttpPort {
  return { supportsStreaming: true, request, resolveShortLink };
}
