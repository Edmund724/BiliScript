import { consumeRuntimeLastError, safePostMessage, sendRuntimeMessage } from "../shared/messaging.js";
import { logInfo } from "@biliscript/core/shared/logging";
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
  resolveRequestTarget,
  type ProviderHttpResponseLike,
  type ProviderHttpStreamBody,
  type ProviderStreamTransport
} from "@biliscript/core/settings/provider-http-shared";
import type {
  OffscreenProviderHttpPortMessage,
  OffscreenProviderHttpPortReply
} from "../shared/messaging-protocol.js";

export type { ProviderHttpResponseLike };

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
  return { ok: true, status };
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

async function providerFetchViaOffscreenImpl(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<ProviderHttpResponseLike> {
  const payload = buildProviderRequestPayload(input, init);
  if (isRequestAborted(init?.signal)) {
    throw makeAbortError();
  }
  const origin = toPermissionMatchPattern(payload.url);
  if (!origin) {
    throw makeHostPermissionGateError("invalid-origin");
  }

  let attempt = 0;
  for (;;) {
    attempt += 1;
    const response = await sendRuntimeMessage({ type: "ensure-offscreen-chat", origin }).catch(() => null);
    if (isRequestAborted(init?.signal)) {
      throw makeAbortError();
    }
    if (response?.ok !== true || response.granted !== true || response.ensured !== true) {
      const status = response?.ok === false ? response.status : undefined;
      throw makeHostPermissionGateError(status === "denied" || status === "invalid-origin" ? status : "ipc-error");
    }
    const port = chrome.runtime.connect({ name: PROVIDER_HTTP_OFFSCREEN_PORT_NAME });
    try {
      return await openProviderStream(port, { action: "provider-http", ...payload }, init?.signal);
    } catch (error) {
      if (attempt >= DISPATCH_MAX_ATTEMPTS || !isRetryableDispatchFailure(error) || isRequestAborted(init?.signal)) {
        throw error;
      }
    }
  }
}

export const providerFetchViaOffscreen: ProviderStreamTransport = Object.assign(
  providerFetchViaOffscreenImpl,
  { supportsStreaming: true as const }
);

type StreamReadWaiter = {
  resolve: (result: ReadableStreamReadResult<Uint8Array>) => void;
  reject: (error: unknown) => void;
};

interface PortStreamResponseHandle {
  enqueue: (chunk: Uint8Array) => void;
  close: () => void;
  error: (err: Error) => void;
  toResponse: (status: unknown) => ProviderHttpResponseLike;
}

function createPortStreamResponse(onCancel: () => void): PortStreamResponseHandle {
  const chunks: Uint8Array[] = [];
  const waiters: StreamReadWaiter[] = [];
  let closed = false;
  let cancelled = false;
  let failedError: Error | null = null;
  let locked = false;
  let bodyUsed = false;

  const flushWaitersDone = (): void => {
    for (let waiter = waiters.shift(); waiter; waiter = waiters.shift()) {
      waiter.resolve({ value: undefined, done: true });
    }
  };

  const enqueue = (chunk: Uint8Array): void => {
    if (closed || cancelled || failedError) {
      return;
    }
    const waiter = waiters.shift();
    if (waiter) {
      waiter.resolve({ value: chunk, done: false });
      return;
    }
    chunks.push(chunk);
  };

  const close = (): void => {
    if (closed || cancelled || failedError) {
      return;
    }
    closed = true;
    flushWaitersDone();
  };

  const error = (err: Error): void => {
    if (closed || cancelled || failedError) {
      return;
    }
    failedError = err;
    chunks.length = 0;
    for (let waiter = waiters.shift(); waiter; waiter = waiters.shift()) {
      waiter.reject(err);
    }
  };

  const cancelStream = (): void => {
    if (closed || cancelled || failedError) {
      return;
    }
    cancelled = true;
    chunks.length = 0;
    flushWaitersDone();
    onCancel();
  };

  const body: ProviderHttpStreamBody = {
    get locked(): boolean {
      return locked;
    },
    getReader() {
      if (locked) {
        throw new TypeError("ReadableStream is locked");
      }
      locked = true;
      return {
        read(): Promise<ReadableStreamReadResult<Uint8Array>> {
          if (failedError) {
            return Promise.reject(failedError);
          }
          const nextChunk = chunks.shift();
          if (nextChunk !== undefined) {
            return Promise.resolve({ value: nextChunk, done: false });
          }
          if (closed || cancelled) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
            waiters.push({ resolve, reject });
          });
        },
        cancel(): Promise<void> {
          cancelStream();
          return Promise.resolve();
        },
        releaseLock(): void {
          locked = false;
        }
      };
    },
    cancel(): Promise<void> {
      if (locked) {
        return Promise.reject(new TypeError("ReadableStream is locked"));
      }
      cancelStream();
      return Promise.resolve();
    }
  };

  const toResponse = (rawStatus: unknown): ProviderHttpResponseLike => {
    const status = normalizeResponseStatus(rawStatus);
    const ok = status >= 200 && status < 300;
    const text = async (): Promise<string> => {
      if (bodyUsed) {
        throw new TypeError("Body has already been used");
      }
      const reader = body.getReader();
      bodyUsed = true;
      const decoder = new TextDecoder();
      let result = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          result += decoder.decode(value, { stream: true });
        }
        result += decoder.decode();
        return result;
      } finally {
        reader.releaseLock();
      }
    };
    const json = async (): Promise<unknown> => JSON.parse(await text());
    return {
      status,
      ok,
      body,
      get bodyUsed(): boolean {
        return bodyUsed;
      },
      text,
      json
    };
  };

  return { enqueue, close, error, toResponse };
}

function openProviderStream(
  port: chrome.runtime.Port,
  payload: OffscreenProviderHttpPortMessage,
  signal?: AbortSignal | null
): Promise<ProviderHttpResponseLike> {
  const encoder = new TextEncoder();

  return new Promise<ProviderHttpResponseLike>((resolve, reject) => {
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
        resolve(portStream.toResponse(reply.status));
        return;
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
  port: chrome.runtime.Port,
  options: AttachProviderHttpPortOptions = {}
): void {
  const streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  const inflight = new Set<InflightProviderStreamEntry>();
  port.onDisconnect.addListener(() => {
    consumeRuntimeLastError();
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

  port.onMessage.addListener(async (rawMsg) => {
    if (!isProviderHttpPortMessage(rawMsg)) {
      return;
    }
    safePostMessage(port, { ok: true, accepted: true } satisfies OffscreenProviderHttpPortReply);
    const entry: InflightProviderStreamEntry = {
      controller: new AbortController(),
      abortReason: null,
      cancelRequestedAt: null
    };
    inflight.add(entry);
    try {
      await forwardProviderRequest(port, rawMsg, entry, streamIdleTimeoutMs);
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
  port: chrome.runtime.Port,
  message: OffscreenProviderHttpPortMessage,
  entry: InflightProviderStreamEntry,
  streamIdleTimeoutMs: number
): Promise<void> {
  const { controller } = entry;
  const target = resolveRequestTarget(message.url, extractOriginFromBaseUrl);
  if (!target) {
    safePostMessage(port, {
      ok: false,
      error: hostPermissionErrorMessage("invalid-origin")
    } satisfies OffscreenProviderHttpPortReply);
    return;
  }
  const permission = await checkHostPermissionFromOffscreen(target);
  if (controller.signal.aborted) {
    return;
  }
  if (!permission.granted) {
    safePostMessage(
      port,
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
    safePostMessage(port, { ok: false, error: errorText(error) } satisfies OffscreenProviderHttpPortReply);
    return;
  }
  safePostMessage(port, { ok: true, status: resp.status } satisfies OffscreenProviderHttpPortReply);
  const body = resp.body;
  if (!body) {
    safePostMessage(port, { ok: true, status: resp.status, done: true } satisfies OffscreenProviderHttpPortReply);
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
        safePostMessage(port, { ok: true, status: resp.status, chunk } satisfies OffscreenProviderHttpPortReply);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      safePostMessage(port, { ok: true, status: resp.status, chunk: tail } satisfies OffscreenProviderHttpPortReply);
    }
  } catch (error) {
    safePostMessage(port, { ok: false, error: errorText(error) } satisfies OffscreenProviderHttpPortReply);
    return;
  } finally {
    if (!streamCompleted) {
      cancelReaderQuietly();
    }
  }
  safePostMessage(port, { ok: true, status: resp.status, done: true } satisfies OffscreenProviderHttpPortReply);
}
