import type { ProviderHttpResponseLike } from "../../settings/provider-http-shared.js";
import { makeAbortedError } from "../../shared/error-helpers.js";

export async function readSseLines(
  response: ProviderHttpResponseLike,
  signal: AbortSignal | null | undefined,
  onLine: (line: string) => void
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("响应没有可读流");
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  let readerCancelled = false;

  const cancelReaderQuietly = async (): Promise<void> => {
    if (readerCancelled || typeof reader.cancel !== "function") {
      return;
    }
    readerCancelled = true;
    try {
      await reader.cancel();
    } catch {
    }
  };

  const onAbort = (): void => {
    void cancelReaderQuietly();
  };

  if (signal) {
    if (signal.aborted) {
      await cancelReaderQuietly();
      if (typeof reader.releaseLock === "function") {
        try {
          reader.releaseLock();
        } catch {
        }
      }
      throw makeAbortedError();
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      if (signal?.aborted) {
        throw makeAbortedError();
      }
      const { value, done } = await reader.read();
      if (done) {
        if (signal?.aborted) {
          throw makeAbortedError();
        }
        completed = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        onLine(rawLine);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      onLine(buffer);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!completed) {
      await cancelReaderQuietly();
    }
    if (typeof reader.releaseLock === "function") {
      try {
        reader.releaseLock();
      } catch {
      }
    }
  }
}
