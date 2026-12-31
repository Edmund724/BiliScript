import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";
import { logInfo } from "@biliscript/core/shared/logging";
import {
  resolveOffscreenPortContext,
  type OffscreenPortContextInput
} from "./offscreen-port-context.js";
import type { OffscreenPortContext } from "./offscreen-port-protocol.js";
import {
  checkHostPermissionFromOffscreen,
  extractOriginFromBaseUrl,
  getHostPermissionGateStatus,
  hostPermissionErrorMessage,
  makeHostPermissionGateError,
  toPermissionMatchPattern
} from "./host-permissions.js";
import {
  buildProviderFetchInit,
  buildProviderRequestPayload,
  errorText,
  isRequestAborted,
  makeAbortError,
  normalizeResponseStatus,
  resolveRequestTarget
} from "@biliscript/core/settings/provider-http-shared";
import type {
  OffscreenProviderHttpPortMessage,
  OffscreenProviderHttpPortReply
} from "../shared/messaging-protocol.js";

import type { HttpStreamPort, HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";

export const PROVIDER_HTTP_OFFSCREEN_PORT_NAME = "provider-http-offscreen" as const;

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000;

export interface AttachProviderHttpPortOptions {
  streamIdleTimeoutMs?: number;
}

const PORT_DISCONNECTED_MESSAGE = "代发通道已断开（offscreen 文档未就绪或被回收），请重试";

const DISPATCH_UNCLAIMED_MESSAGE = "代发通道无人接管（offscreen 文档未就绪或被回收），请重试";

const STREAM_IDLE_TIMEOUT_MESSAGE = "流式响应读取超时 (stream idle timeout)";

const DISPATCH_ACK_TIMEOUT_MS = 2000;

const DISPATCH_MAX_ATTEMPTS = 2;

function makeUnclaimedPortError(): Error & { dispatchUnclaimed: true } {
  return Object.assign(new Error(DISPATCH_UNCLAIMED_MESSAGE), { dispatchUnclaimed: true as const });
}

function makeDisconnectedPortError(): Error & { portDisconnected: true } {
  return Object.assign(new Error(PORT_DISCONNECTED_MESSAGE), { portDisconnected: true as const });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRetryableDispatchFailure(error: unknown): boolean {
  return isRecord(error) && Boolean(error.dispatchUnclaimed || error.portDisconnected);
}

function parsePortReply(raw: unknown): OffscreenProviderHttpPortReply {
  if (!isRecord(raw) || raw.ok !== true) {
    return {
      ok: false,
      ...(isRecord(raw) && typeof raw.error === "string" ? { error: raw.error } : {})
    };
  }
  if (raw.accepted === true) {
    return { ok: true, accepted: true };
  }
  const status = normalizeResponseStatus(raw.status);
  if (raw.chunk) {
    return { ok: true, status, chunk: String(raw.chunk) };
  }
  if (raw.done === true) {
    return { ok: true, status, done: true };
  }
  return { ok: true, status, ...(typeof raw.retryAfter === "string" ? { retryAfter: raw.retryAfter } : {}) };
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isProviderHttpPortMessage(raw: unknown): raw is OffscreenProviderHttpPortMessage {
  return (
    isRecord(raw) &&
    raw.action === "provider-http" &&
    (raw.url === undefined || typeof raw.url === "string") &&
    (raw.method === undefined || typeof raw.method === "string") &&
    (raw.body === undefined || typeof raw.body === "string") &&
    (raw.headers === undefined || isStringRecord(raw.headers))
  );
}

async function requestViaOffscreen(request: HttpStreamRequest): Promise<HttpStreamResponse> {
  const { url, signal } = request;
  const payload = buildProviderRequestPayload(url, request);
  if (isRequestAborted(signal)) {
    throw makeAbortError();
  }
  const origin = toPermissionMatchPattern(payload.url);
  if (!origin) {
    throw makeHostPermissionGateError("invalid-origin");
  }

  let attempt = 0;
  for (;;) {
    attempt += 1;
    const response = await sendRuntimeMessage({ type: "ensure-offscreen", origin }).catch(() => null);
    if (isRequestAborted(signal)) {
      throw makeAbortError();
    }
    if (response?.ok !== true || response.granted !== true || response.ensured !== true) {
      const status = response?.ok === false ? response.status : undefined;
      throw makeHostPermissionGateError(status === "denied" || status === "invalid-origin" ? status : "ipc-error");
    }
    const port = chrome.runtime.connect({ name: PROVIDER_HTTP_OFFSCREEN_PORT_NAME });
    try {
      return await openProviderStream(port, { action: "provider-http", ...payload }, signal);
    } catch (error) {
      if (attempt >= DISPATCH_MAX_ATTEMPTS || !isRetryableDispatchFailure(error) || isRequestAborted(signal)) {
        throw error;
      }
    }
  }
}

export const offscreenProviderHttp: HttpStreamPort = {
  supportsStreaming: true,
  request: requestViaOffscreen
};

function createPortStreamResponse(onCancel: () => void) {
  const chunks: Uint8Array[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  let failure: Error | undefined;
  let consumed = false;

  function close(): void {
    closed = true;
    wake?.();
  }

  async function cancel(): Promise<void> {
    chunks.length = 0;
    if (closed) return;
    close();
    onCancel();
  }

  const stream: AsyncIterable<Uint8Array> = {
    async *[Symbol.asyncIterator]() {
      if (consumed) throw new TypeError("响应正文已读取");
      consumed = true;
      try {
        while (true) {
          if (failure) throw failure;
          const chunk = chunks.shift();
          if (chunk) {
            yield chunk;
          } else if (closed) {
            return;
          } else {
            await new Promise<void>((resolve) => { wake = resolve; });
            wake = undefined;
          }
        }
      } finally {
        await cancel();
      }
    }
  };

  async function text(): Promise<string> {
    const decoder = new TextDecoder();
    let result = "";
    for await (const chunk of stream) {
      result += decoder.decode(chunk, { stream: true });
    }
    return result + decoder.decode();
  }

  return {
    enqueue(chunk: Uint8Array) {
      chunks.push(chunk);
      wake?.();
    },
    close,
    error(err: Error) {
      failure = err;
      chunks.length = 0;
      close();
    },
    toResponse(url: string, rawStatus: unknown, retryAfter?: string): HttpStreamResponse {
      const status = normalizeResponseStatus(rawStatus);
      return {
        url,
        status,
        ok: status >= 200 && status < 300,
        headers: retryAfter ? { "retry-after": retryAfter } : {},
        stream,
        text,
        async json(): Promise<unknown> { return JSON.parse(await text()); },
        async bytes() { return new TextEncoder().encode(await text()); },
        cancel
      };
    }
  };
}

function openProviderStream(
  port: chrome.runtime.Port,
  payload: OffscreenProviderHttpPortMessage,
  signal?: AbortSignal | null
): Promise<HttpStreamResponse> {
  const encoder = new TextEncoder();

  return new Promise<HttpStreamResponse>((resolve, reject) => {
    let settled = false;
    let streamDone = false;
    let ackTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAckTimer = (): void => {
      if (ackTimer !== null) {
        clearTimeout(ackTimer);
        ackTimer = null;
      }
    };
    const releasePort = (): void => {
      clearAckTimer();
      signal?.removeEventListener("abort", onAbort);
      try {
        port.disconnect();
      } catch {
      }
    };
    const portStream = createPortStreamResponse(() => {
      if (!streamDone) {
        streamDone = true;
        releasePort();
      }
    });
    const closeStream = (): void => {
      if (streamDone) {
        return;
      }
      streamDone = true;
      releasePort();
      portStream.close();
    };
    const failStream = (message: string): void => {
      if (streamDone) {
        return;
      }
      streamDone = true;
      releasePort();
      portStream.error(new Error(message));
    };
    const onAbort = (): void => {
      if (!settled) {
        settled = true;
        releasePort();
        reject(makeAbortError());
        return;
      }
      failStream("请求已中止");
    };

    port.onMessage.addListener((raw) => {
      const reply = parsePortReply(raw);
      clearAckTimer();
      if (!reply.ok) {
        const message = reply.error || "请求失败";
        if (settled) {
          failStream(message);
          return;
        }
        settled = true;
        releasePort();
        const gateStatus = getHostPermissionGateStatus(message);
        reject(gateStatus ? makeHostPermissionGateError(gateStatus) : new Error(message));
        return;
      }
      if ("accepted" in reply && reply.accepted) {
        return;
      }
      if (!settled) {
        settled = true;
        resolve(portStream.toResponse(payload.url ?? "", reply.status, "retryAfter" in reply ? reply.retryAfter : undefined));
      }
      if (streamDone) {
        return;
      }
      if ("chunk" in reply && reply.chunk) {
        portStream.enqueue(encoder.encode(reply.chunk));
        return;
      }
      if ("done" in reply && reply.done) {
        closeStream();
      }
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      if (!settled) {
        settled = true;
        releasePort();
        reject(makeDisconnectedPortError());
        return;
      }
      failStream(PORT_DISCONNECTED_MESSAGE);
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    ackTimer = setTimeout(() => {
      ackTimer = null;
      if (settled || streamDone) {
        return;
      }
      settled = true;
      streamDone = true;
      releasePort();
      reject(makeUnclaimedPortError());
    }, DISPATCH_ACK_TIMEOUT_MS);
    port.postMessage(payload);
  });
}

type OffscreenHttpAbortReason = "port-disconnect" | "idle-timeout";

interface InflightProviderStreamEntry {
  controller: AbortController;
  abortReason: OffscreenHttpAbortReason | null;
  cancelRequestedAt: number | null;
}

export function attachProviderHttpPort(
  input: OffscreenPortContextInput,
  options: AttachProviderHttpPortOptions = {}
): void {
  const ctx = resolveOffscreenPortContext(input);
  const { port } = ctx;
  const streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  const inflight = new Set<InflightProviderStreamEntry>();
  ctx.onCleanup(() => {
    const requestedAt = Date.now();
    for (const entry of inflight) {
      if (entry.cancelRequestedAt === null) {
        entry.cancelRequestedAt = requestedAt;
        entry.abortReason = "port-disconnect";
      }
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
    }
    inflight.clear();
  });

  const onMessage = (rawMsg: unknown): void => {
    if (!isProviderHttpPortMessage(rawMsg) || !ctx.isConnected()) {
      return;
    }
    void handleProviderRequest(rawMsg);
  };

  async function handleProviderRequest(message: OffscreenProviderHttpPortMessage): Promise<void> {
    ctx.post({ ok: true, accepted: true } satisfies OffscreenProviderHttpPortReply);
    const entry: InflightProviderStreamEntry = {
      controller: new AbortController(),
      abortReason: null,
      cancelRequestedAt: null
    };
    inflight.add(entry);
    try {
      await forwardProviderRequest(ctx, message, entry, streamIdleTimeoutMs);
    } catch (error) {
      if (ctx.isConnected()) {
        ctx.post({ ok: false, error: errorText(error) } satisfies OffscreenProviderHttpPortReply);
      }
      ctx.onError(error);
    } finally {
      inflight.delete(entry);
      if (entry.cancelRequestedAt !== null) {
        const upstreamEndedAt = Date.now();
        logInfo("[BILISCRIPT] cancel stop-loss", {
          channel: "provider-http-offscreen",
          reason: entry.abortReason ?? "port-disconnect",
          cancelRequestedAt: entry.cancelRequestedAt,
          upstreamEndedAt,
          stopLatencyMs: Math.max(0, upstreamEndedAt - entry.cancelRequestedAt)
        });
      }
    }
  }

  port.onMessage.addListener(onMessage);
  ctx.onCleanup(() => {
    try {
      port.onMessage.removeListener(onMessage);
    } catch {
    }
  });
}

function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  controller: AbortController,
  idleTimeoutMs: number,
  onIdleTimeout?: () => void
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (idleTimeoutMs <= 0) {
    return reader.read();
  }
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      onIdleTimeout?.();
      if (!controller.signal.aborted) {
        controller.abort();
      }
      reject(new Error(STREAM_IDLE_TIMEOUT_MESSAGE));
    }, idleTimeoutMs);

    const onSignalAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(makeAbortError());
    };

    if (controller.signal.aborted) {
      onSignalAbort();
      return;
    }
    controller.signal.addEventListener("abort", onSignalAbort, { once: true });

    reader.read().then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", onSignalAbort);
        resolve(result);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", onSignalAbort);
        reject(err);
      }
    );
  });
}

async function forwardProviderRequest(
  ctx: OffscreenPortContext<unknown>,
  message: OffscreenProviderHttpPortMessage,
  entry: InflightProviderStreamEntry,
  streamIdleTimeoutMs: number
): Promise<void> {
  const { controller } = entry;
  const target = resolveRequestTarget(message.url, extractOriginFromBaseUrl);
  if (!target) {
    ctx.post({
      ok: false,
      error: hostPermissionErrorMessage("invalid-origin")
    } satisfies OffscreenProviderHttpPortReply);
    return;
  }
  const permission = await checkHostPermissionFromOffscreen(target);
  if (controller.signal.aborted || ctx.signal.aborted) {
    return;
  }
  if (!permission.granted) {
    ctx.post(
      {
        ok: false,
        error: hostPermissionErrorMessage(permission.status)
      } satisfies OffscreenProviderHttpPortReply
    );
    return;
  }
  let resp: Response;
  try {
    resp = await fetch(
      target,
      buildProviderFetchInit({ method: message.method, headers: message.headers, body: message.body }, controller.signal)
    );
  } catch (error) {
    ctx.post({ ok: false, error: errorText(error) } satisfies OffscreenProviderHttpPortReply);
    return;
  }
  const retryAfter = resp.headers?.get("retry-after");
  ctx.post({ ok: true, status: resp.status, ...(retryAfter ? { retryAfter } : {}) } satisfies OffscreenProviderHttpPortReply);
  const body = resp.body;
  if (!body) {
    ctx.post({ ok: true, status: resp.status, done: true } satisfies OffscreenProviderHttpPortReply);
    return;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let streamCompleted = false;
  let readerCancelled = false;
  const cancelReaderQuietly = (): void => {
    if (readerCancelled || typeof reader.cancel !== "function") {
      return;
    }
    readerCancelled = true;
    try {
      const cancelResult = reader.cancel();
      if (cancelResult && typeof cancelResult.catch === "function") {
        cancelResult.catch(() => {});
      }
    } catch {
    }
  };
  try {
    while (true) {
      const { value, done } = await readChunkWithIdleTimeout(
        reader,
        controller,
        streamIdleTimeoutMs,
        () => {
          if (entry.cancelRequestedAt === null) {
            entry.cancelRequestedAt = Date.now();
            entry.abortReason = "idle-timeout";
          }
          cancelReaderQuietly();
        }
      );
      if (done) {
        streamCompleted = true;
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      if (chunk) {
        ctx.post({ ok: true, status: resp.status, chunk } satisfies OffscreenProviderHttpPortReply);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      ctx.post({ ok: true, status: resp.status, chunk: tail } satisfies OffscreenProviderHttpPortReply);
    }
  } catch (error) {
    ctx.post({ ok: false, error: errorText(error) } satisfies OffscreenProviderHttpPortReply);
    return;
  } finally {
    if (!streamCompleted) {
      cancelReaderQuietly();
    }
  }
  ctx.post({ ok: true, status: resp.status, done: true } satisfies OffscreenProviderHttpPortReply);
}
