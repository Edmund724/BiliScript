import type {
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "@biliscript/core/ports/http-stream";

type ResponseHead = Pick<HttpStreamResponse, "url" | "status" | "headers">;

declare function __httpReserve(): string;
declare function __httpOpen(id: string, request: string, body: Uint8Array | null): Promise<string>;
declare function __httpRead(id: string): Promise<Uint8Array | null>;
declare function __httpCancel(id: string): void;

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

async function request({ signal, body, ...options }: HttpStreamRequest): Promise<HttpStreamResponse> {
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

export function createHttpPort(): HttpStreamPort {
  return { supportsStreaming: true, request };
}
