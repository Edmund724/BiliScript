import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { makeAbortError } from "@biliscript/core/settings/provider-http-shared";
import { makeHostPermissionGateError } from "./host-permissions.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";
import type { EnsureOffscreenMessage } from "../shared/messaging-protocol.js";
import {
  isOffscreenPortAckFrame,
  type OffscreenPortPolicy
} from "./offscreen-port-protocol.js";

export const DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS = 2000;

export type OffscreenPortCloseReason = "port-disconnect" | "aborted" | "closed";

export type OffscreenPortFailureReason = "ack-timeout" | "disconnected-before-ack" | "connect-failed";

export interface OffscreenEnsureOptions {
  readonly origin?: string;
  readonly recreate?: boolean;
  readonly signal?: AbortSignal | null;
}

export interface OffscreenEnsureGateOptions {
  readonly origin?: string;
}

export interface OffscreenEnsureContext {
  readonly attempt: number;
  readonly recreate: boolean;
}

export type OffscreenEnsureInput =
  | OffscreenEnsureGateOptions
  | ((context: OffscreenEnsureContext) => Promise<void>);

export interface OffscreenPortAckWaitOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal | null;
}

export type OffscreenPortAckFailureKind = "timeout" | "disconnected";

export class OffscreenPortAckError extends Error {
  readonly kind: OffscreenPortAckFailureKind;

  constructor(kind: OffscreenPortAckFailureKind, portName: string) {
    super(
      kind === "timeout"
        ? `离屏端口 ${portName} 活性确认超时`
        : `离屏端口 ${portName} 在活性确认前断开`
    );
    this.name = "OffscreenPortAckError";
    this.kind = kind;
  }
}

export interface OffscreenPortClientErrorOptions {
  readonly message: string;
  readonly portName: string;
  readonly policy: OffscreenPortPolicy;
  readonly reason: OffscreenPortFailureReason;
  readonly attempts: number;
  readonly retried: boolean;
  readonly cause?: unknown;
}

export class OffscreenPortClientError extends Error {
  readonly portName: string;
  readonly policy: OffscreenPortPolicy;
  readonly reason: OffscreenPortFailureReason;
  readonly attempts: number;
  readonly retried: boolean;

  constructor(options: OffscreenPortClientErrorOptions) {
    super(
      options.message,
      options.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = "OffscreenPortClientError";
    this.portName = options.portName;
    this.policy = options.policy;
    this.reason = options.reason;
    this.attempts = options.attempts;
    this.retried = options.retried;
  }
}

export interface OffscreenPortConnection {
  readonly name: string;
  readonly policy: OffscreenPortPolicy;
  readonly port: chrome.runtime.Port;
  readonly closed: boolean;
  postMessage(message: unknown): boolean;
  onMessage(listener: (message: unknown) => void): () => void;
  onDisconnect(listener: (reason: OffscreenPortCloseReason) => void): () => void;
  close(): void;
}

export interface OpenOffscreenPortOptions {
  readonly name: string;
  readonly policy: OffscreenPortPolicy;
  readonly ensure?: OffscreenEnsureInput | false;
  readonly ackTimeoutMs?: number;
  readonly signal?: AbortSignal | null;
  readonly payload?: unknown;
  readonly onMessage?: (message: unknown) => void;
  readonly onDisconnect?: (reason: OffscreenPortCloseReason) => void;
}

function normalizeTimeout(value: number | undefined): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS;
}

function disconnectQuietly(port: chrome.runtime.Port): void {
  try {
    port.disconnect();
  } catch {
  }
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(makeAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(makeAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

export async function ensureOffscreenPort(options: OffscreenEnsureOptions = {}): Promise<void> {
  const signal = options.signal ?? null;
  if (signal?.aborted) {
    throw makeAbortError();
  }
  const message: EnsureOffscreenMessage = {
    type: "ensure-offscreen",
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    ...(options.recreate === true ? { recreate: true } : {})
  };
  const response = await raceWithSignal(
    sendRuntimeMessage(message).catch(() => null),
    signal
  );
  if (signal?.aborted) {
    throw makeAbortError();
  }
  if (!response || response.ok !== true) {
    const status = response && response.ok === false ? response.status : undefined;
    throw makeHostPermissionGateError(
      status === "denied" || status === "invalid-origin" ? status : "ipc-error"
    );
  }
  if (options.origin !== undefined && response.granted !== true) {
    throw makeHostPermissionGateError("ipc-error");
  }
  if (response.ensured !== true) {
    throw makeHostPermissionGateError("ipc-error");
  }
}

export function waitForOffscreenPortAck(
  port: chrome.runtime.Port,
  options: OffscreenPortAckWaitOptions = {}
): Promise<void> {
  const signal = options.signal ?? null;
  if (signal?.aborted) {
    return Promise.reject(makeAbortError());
  }
  const timeoutMs = normalizeTimeout(options.timeoutMs);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        port.onMessage.removeListener(onMessage);
      } catch {
      }
      try {
        port.onDisconnect.removeListener(onDisconnect);
      } catch {
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const finish = (): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      cleanup();
      return true;
    };

    const onMessage = (raw: unknown): void => {
      if (!isOffscreenPortAckFrame(raw)) {
        return;
      }
      if (finish()) {
        resolve();
      }
    };

    const onDisconnect = (): void => {
      consumeRuntimeLastError();
      if (finish()) {
        reject(new OffscreenPortAckError("disconnected", port.name));
      }
    };

    const onAbort = (): void => {
      if (finish()) {
        reject(makeAbortError());
      }
    };

    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    timer = setTimeout(() => {
      if (finish()) {
        reject(new OffscreenPortAckError("timeout", port.name));
      }
    }, timeoutMs);
  });
}

interface ConnectionInternal {
  readonly connection: OffscreenPortConnection;
  markOpened(): boolean;
  discard(): void;
}

function createConnection(
  port: chrome.runtime.Port,
  options: OpenOffscreenPortOptions
): ConnectionInternal {
  const messageListeners = new Set<(message: unknown) => void>();
  const disconnectListeners = new Set<(reason: OffscreenPortCloseReason) => void>();
  if (options.onMessage) {
    messageListeners.add(options.onMessage);
  }
  if (options.onDisconnect) {
    disconnectListeners.add(options.onDisconnect);
  }
  const pending: unknown[] = [];
  const signal = options.signal ?? null;
  let opened = false;
  let closed = false;
  let lastReason: OffscreenPortCloseReason | null = null;
  let abortListener: (() => void) | null = null;

  const notifyOne = (listener: (reason: OffscreenPortCloseReason) => void, reason: OffscreenPortCloseReason): void => {
    try {
      listener(reason);
    } catch (error) {
      logWarn("[BILISCRIPT] offscreen port disconnect listener failed", {
        port: options.name,
        error: getErrorMessage(error)
      });
    }
  };

  const dispatchMessage = (raw: unknown): void => {
    for (const listener of [...messageListeners]) {
      try {
        listener(raw);
      } catch (error) {
        logWarn("[BILISCRIPT] offscreen port message listener failed", {
          port: options.name,
          error: getErrorMessage(error)
        });
      }
    }
  };

  const detachSignal = (): void => {
    if (abortListener && signal) {
      signal.removeEventListener("abort", abortListener);
    }
    abortListener = null;
  };

  const detachPortListeners = (): void => {
    try {
      port.onMessage.removeListener(onPortMessage);
    } catch {
    }
    try {
      port.onDisconnect.removeListener(onPortDisconnect);
    } catch {
    }
  };

  const cleanup = (reason: OffscreenPortCloseReason, disconnectPort: boolean, notify: boolean): void => {
    if (closed) {
      return;
    }
    closed = true;
    lastReason = reason;
    detachPortListeners();
    detachSignal();
    pending.length = 0;
    if (notify && opened) {
      for (const listener of [...disconnectListeners]) {
        notifyOne(listener, reason);
      }
    }
    disconnectListeners.clear();
    messageListeners.clear();
    if (disconnectPort) {
      disconnectQuietly(port);
    }
  };

  const onPortDisconnect = (): void => {
    consumeRuntimeLastError();
    cleanup("port-disconnect", false, true);
  };

  const onPortMessage = (raw: unknown): void => {
    if (isOffscreenPortAckFrame(raw)) {
      return;
    }
    if (!opened) {
      pending.push(raw);
      return;
    }
    dispatchMessage(raw);
  };

  const onAbort = (): void => {
    cleanup("aborted", true, true);
  };

  port.onMessage.addListener(onPortMessage);
  port.onDisconnect.addListener(onPortDisconnect);

  const connection: OffscreenPortConnection = {
    name: options.name,
    policy: options.policy,
    port,
    get closed() {
      return closed;
    },
    postMessage(message: unknown): boolean {
      if (closed) {
        return false;
      }
      try {
        port.postMessage(message);
        return true;
      } catch {
        cleanup("port-disconnect", true, true);
        return false;
      }
    },
    onMessage(listener: (message: unknown) => void): () => void {
      if (closed) {
        return () => {};
      }
      messageListeners.add(listener);
      return () => {
        messageListeners.delete(listener);
      };
    },
    onDisconnect(listener: (reason: OffscreenPortCloseReason) => void): () => void {
      if (closed) {
        if (lastReason) {
          notifyOne(listener, lastReason);
        }
        return () => {};
      }
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
    close(): void {
      cleanup("closed", true, true);
    }
  };

  const hasPayload =
    Object.prototype.hasOwnProperty.call(options, "payload") && options.payload !== undefined;

  return {
    connection,
    markOpened(): boolean {
      if (closed) {
        return false;
      }
      opened = true;
      if (signal) {
        if (signal.aborted) {
          cleanup("aborted", true, false);
          return false;
        }
        abortListener = onAbort;
        signal.addEventListener("abort", abortListener, { once: true });
      }
      const queued = pending.splice(0);
      for (const raw of queued) {
        dispatchMessage(raw);
      }
      if (hasPayload) {
        return connection.postMessage(options.payload);
      }
      return true;
    },
    discard(): void {
      cleanup("closed", true, false);
    }
  };
}

function describeClientFailure(
  portName: string,
  policy: OffscreenPortPolicy,
  reason: OffscreenPortFailureReason
): string {
  const prefix = `离屏端口 ${portName} `;
  if (reason === "ack-timeout") {
    return policy === "stateful"
      ? `${prefix}活性确认超时，有状态端口不自动重连，请重新发起操作`
      : `${prefix}活性确认超时，已重试 1 次仍失败，请稍后重试`;
  }
  if (reason === "disconnected-before-ack") {
    return policy === "stateful"
      ? `${prefix}在活性确认前断开，有状态端口不自动重连，请重新发起操作`
      : `${prefix}在活性确认前断开，已重试 1 次仍失败，请稍后重试`;
  }
  return policy === "stateful"
    ? `${prefix}建立连接失败，有状态端口不自动重连，请重新发起操作`
    : `${prefix}建立连接失败，已重试 1 次仍失败，请稍后重试`;
}

function makeClientError(
  options: OpenOffscreenPortOptions,
  reason: OffscreenPortFailureReason,
  attempt: number,
  cause?: unknown
): OffscreenPortClientError {
  return new OffscreenPortClientError({
    message: describeClientFailure(options.name, options.policy, reason),
    portName: options.name,
    policy: options.policy,
    reason,
    attempts: attempt,
    retried: attempt > 1,
    ...(cause === undefined ? {} : { cause })
  });
}

export async function openOffscreenPort(
  options: OpenOffscreenPortOptions
): Promise<OffscreenPortConnection> {
  const signal = options.signal ?? null;
  const maxAttempts = options.policy === "idempotent" ? 2 : 1;
  const ensure = options.ensure ?? {};
  const ackTimeoutMs = normalizeTimeout(options.ackTimeoutMs);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      throw makeAbortError();
    }
    if (ensure !== false) {
      if (typeof ensure === "function") {
        await ensure({ attempt, recreate: attempt > 1 });
      } else {
        await ensureOffscreenPort({
          ...(ensure.origin === undefined ? {} : { origin: ensure.origin }),
          ...(attempt > 1 ? { recreate: true } : {}),
          signal
        });
      }
    }
    if (signal?.aborted) {
      throw makeAbortError();
    }

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: options.name });
    } catch (error) {
      if (signal?.aborted) {
        throw makeAbortError();
      }
      if (attempt < maxAttempts) {
        continue;
      }
      throw makeClientError(options, "connect-failed", attempt, error);
    }

    const internal = createConnection(port, options);
    try {
      await waitForOffscreenPortAck(port, { timeoutMs: ackTimeoutMs, signal });
    } catch (error) {
      internal.discard();
      if (signal?.aborted) {
        throw makeAbortError();
      }
      if (error instanceof OffscreenPortAckError) {
        const reason: OffscreenPortFailureReason =
          error.kind === "timeout" ? "ack-timeout" : "disconnected-before-ack";
        if (attempt < maxAttempts) {
          continue;
        }
        throw makeClientError(options, reason, attempt, error);
      }
      throw error;
    }

    if (signal?.aborted) {
      internal.discard();
      throw makeAbortError();
    }
    if (!internal.markOpened()) {
      if (signal?.aborted) {
        throw makeAbortError();
      }
      throw makeClientError(options, "connect-failed", attempt);
    }
    return internal.connection;
  }

  throw makeClientError(options, "connect-failed", maxAttempts);
}
