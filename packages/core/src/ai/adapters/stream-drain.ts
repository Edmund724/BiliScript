import type { HttpStreamResponse } from "../../ports/http-stream.js";
import { makeAbortedError } from "../../shared/error-helpers.js";

export async function readSseLines(
  response: HttpStreamResponse,
  signal: AbortSignal | null | undefined,
  onLine: (line: string) => void
): Promise<void> {
  const cancel = (): void => {
    void response.cancel().catch(() => {});
  };
  if (signal?.aborted) {
    cancel();
    throw makeAbortedError();
  }
  const decoder = new TextDecoder();
  let buffer = "";
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for await (const chunk of response.stream) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        onLine(rawLine);
        if (signal?.aborted) throw makeAbortedError();
      }
    }
    if (signal?.aborted) throw makeAbortedError();
    buffer += decoder.decode();
    if (buffer.trim()) {
      onLine(buffer);
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
