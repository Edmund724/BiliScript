import {
  describeStreamingCloseError,
  describeStreamingErrorRetryable,
  type StreamingProtocolDriver,
  type StreamingProtocolEvent
} from "@biliscript/core/asr/streaming";

export interface StreamingFailure {
  message: string;
  retryable: boolean;
}

export interface StreamingConnectionHandlers {
  onCaption(text: string, final: boolean, id?: string): void;
  onStatus?(message: string): void;
}

export interface StreamingConnection {
  readonly isReady: boolean;
  sendAudio(pcm: Uint8Array): boolean;
  close(sendStop?: boolean): void;
}

export interface StreamingAttempt {
  readonly connection: StreamingConnection;
  readonly ready: Promise<void>;
  readonly failed: Promise<StreamingFailure>;
}

const READY_TIMEOUT_MS = 15000;

function closeFailure(code: number, reason: string): StreamingFailure {
  return describeStreamingCloseError(code, reason);
}

function normalizeMessageData(data: unknown): Promise<string | Uint8Array> {
  if (typeof data === "string") return Promise.resolve(data);
  if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return Promise.resolve(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return data.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return Promise.resolve(new Uint8Array());
}

export function createStreamingAttempt(
  driver: StreamingProtocolDriver,
  handlers: StreamingConnectionHandlers
): StreamingAttempt {
  let readyResolve!: () => void;
  let readyReject!: (failure: StreamingFailure) => void;
  let failureResolve!: (failure: StreamingFailure) => void;
  let settled = false;
  let failed = false;
  let ready = false;
  let closedByUs = false;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let messageChain: Promise<void> = Promise.resolve();

  const readyPromise = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const failedPromise = new Promise<StreamingFailure>((resolve) => {
    failureResolve = resolve;
  });

  const fail = (failure: StreamingFailure): void => {
    if (failed) return;
    failed = true;
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }
    if (!settled) {
      settled = true;
      readyReject(failure);
    }
    failureResolve(failure);
  };

  let ws: WebSocket;
  try {
    ws = new WebSocket(driver.url);
    ws.binaryType = "arraybuffer";
  } catch (error) {
    const failure: StreamingFailure = {
      message: error instanceof Error && error.message ? error.message : "无法创建 WebSocket 连接",
      retryable: false
    };
    settled = true;
    readyReject(failure);
    failureResolve(failure);
    return {
      connection: {
        isReady: false,
        sendAudio: () => false,
        close: () => {}
      },
      ready: readyPromise,
      failed: failedPromise
    };
  }

  const sendRaw = (message: string | Uint8Array): void => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (typeof message === "string") {
      ws.send(message);
    } else {
      const buffer = new ArrayBuffer(message.byteLength);
      new Uint8Array(buffer).set(message);
      ws.send(buffer);
    }
  };

  const drainOutgoing = (): void => {
    for (const message of driver.drainOutgoing()) sendRaw(message);
  };

  const markReady = (): void => {
    if (ready || failed) return;
    ready = true;
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }
    if (!settled) {
      settled = true;
      readyResolve();
    }
  };

  const handleEvent = (event: StreamingProtocolEvent): void => {
    switch (event.kind) {
      case "ready":
        markReady();
        break;
      case "interim":
        handlers.onCaption(event.text, false, event.id);
        break;
      case "final":
        handlers.onCaption(event.text, true, event.id);
        break;
      case "error": {
        const retryable = event.retryable ?? (event.fatal && describeStreamingErrorRetryable(event.message));
        if (!event.fatal) {
          handlers.onStatus?.(event.message);
          break;
        }
        fail({ message: event.message, retryable });
        if (!closedByUs) {
          closedByUs = true;
          try {
            ws.close(1000);
          } catch {}
        }
        break;
      }
      default: {
        const _exhaustive: never = event;
        void _exhaustive;
      }
    }
  };

  ws.addEventListener("open", () => {
    if (closedByUs) return;
    for (const message of driver.buildInitialMessages()) sendRaw(message);
    if (driver.readyOnOpen) markReady();
  });

  ws.addEventListener("message", (event) => {
    if (failed || closedByUs) return;
    messageChain = messageChain
      .then(async () => {
        if (failed || closedByUs) return;
        const data = await normalizeMessageData(event.data);
        const events = driver.handleMessage(data);
        for (const protocolEvent of events) {
          if (failed || closedByUs) break;
          handleEvent(protocolEvent);
        }
        if (!failed && !closedByUs) drainOutgoing();
      })
      .catch(() => {});
  });

  ws.addEventListener("close", (event) => {
    if (closedByUs) return;
    closedByUs = true;
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }
    if (failed) return;
    const failure = closeFailure(event.code, event.reason);
    fail(failure);
  });

  ws.addEventListener("error", () => {
    if (closedByUs || failed) return;
    fail({
      message: "无法连接实时识别服务，请检查网络、端点地址或密钥是否正确。",
      retryable: true
    });
  });

  readyTimer = setTimeout(() => {
    if (ready || failed) return;
    fail({ message: "实时识别连接超时，请检查网络后重试。", retryable: true });
    closedByUs = true;
    try {
      ws.close(1000);
    } catch {}
  }, READY_TIMEOUT_MS);

  return {
    connection: {
      get isReady() {
        return ready && !failed && !closedByUs;
      },
      sendAudio(pcm) {
        if (!ready || failed || closedByUs || ws.readyState !== WebSocket.OPEN) return false;
        const message = driver.buildAudioMessage(pcm);
        const messages = Array.isArray(message) ? message : [message];
        try {
          for (const item of messages) sendRaw(item);
          return true;
        } catch {
          return false;
        }
      },
      close(sendStop = true) {
        if (closedByUs) return;
        closedByUs = true;
        if (readyTimer !== undefined) {
          clearTimeout(readyTimer);
          readyTimer = undefined;
        }
        try {
          if (sendStop && ws.readyState === WebSocket.OPEN) {
            const stop = driver.buildStopMessage();
            if (stop) ws.send(stop);
          }
          ws.close(1000);
        } catch {}
      }
    },
    ready: readyPromise,
    failed: failedPromise
  };
}
